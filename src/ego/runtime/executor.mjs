/**
 * 通用执行器（运行在 ego 内嵌 Node 中）。
 *
 * 职责：
 * 1. 按动作词表分发执行（导航/交互/键盘/鼠标/页面/等待/对话框/网络/存储/仿真/代码）；
 * 2. 交互类动作带「效果校验 + 升级重试」：DOM 动作无效时升级为真实鼠标事件；
 * 3. 断言统一走 assertions.mjs（Web-First 轮询）；
 * 4. 失败自动采集证据（快照/截图/console/network）；
 * 5. 输出结构化结果（步骤状态/耗时/错误分类/升级轮次）。
 *
 * 纪律：只用官方 helper 与 page.cdp()，不修改 ego。
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveTarget, resolveCss, LocatorError } from './locator.mjs';
import { runAssertion, AssertionError } from './assertions.mjs';
import { withQuery } from './query.mjs';
import { evalWithArg, waitForExpression } from './eval.mjs';
import { createEventPump } from './event-pump.mjs';

const DEFAULT_ACTION_TIMEOUT_MS = 5000;
const DEFAULT_NAV_TIMEOUT_MS = 20000;
const DEFAULT_ASSERT_TIMEOUT_MS = 5000;

/**
 * 按所有权恢复/接管 TaskSpace（ego 原生 ownership 语义）：
 * - agent → taskSpace(id)
 * - agentDelegatedToUser → takeOverTaskSpace(id)
 * - user → claimTaskSpace(id)
 * 要求 space 已存在；绝不新建 Space（ego 指南：不要用新 Space 恢复）。
 */
async function resolveExistingTaskSpace(spaceName, { claim = false } = {}) {
  if (typeof listTaskSpaces !== 'function') {
    throw Object.assign(new Error('当前 ego 版本不支持 listTaskSpaces，无法安全恢复会话'), { code: 'CAPABILITY_UNAVAILABLE' });
  }
  const spaces = await listTaskSpaces();
  const entry = (spaces ?? []).find((s) => s.name === spaceName || String(s.id) === String(spaceName));
  if (!entry) {
    throw Object.assign(new Error(`TaskSpace 不存在：${spaceName}（不会新建 Space）`), { code: 'EGO_SPACE_NOT_FOUND' });
  }
  // finish({keep}) 后的 space 需要 claim 才能继续（guide：claim 后 adopt keep 的 tab）
  if (claim) {
    if (typeof claimTaskSpace !== 'function') {
      throw Object.assign(new Error('当前 ego 版本不支持 claimTaskSpace'), { code: 'CAPABILITY_UNAVAILABLE' });
    }
    return claimTaskSpace(entry.id);
  }
  if (entry.ownership === 'agent') return taskSpace(entry.id);
  if (entry.ownership === 'agentDelegatedToUser') {
    if (typeof takeOverTaskSpace !== 'function') {
      throw Object.assign(new Error('当前 ego 版本不支持 takeOverTaskSpace'), { code: 'CAPABILITY_UNAVAILABLE' });
    }
    return takeOverTaskSpace(entry.id);
  }
  if (entry.ownership === 'user') {
    if (typeof claimTaskSpace !== 'function') {
      throw Object.assign(new Error('当前 ego 版本不支持 claimTaskSpace'), { code: 'CAPABILITY_UNAVAILABLE' });
    }
    return claimTaskSpace(entry.id);
  }
  return taskSpace(entry.id);
}

/** 选择初始页面：接管/恢复时优先 userPage；无管理页时按 guide adopt 保留下来的 tab */
async function selectInitialPage(task, preferUser) {
  const managed = await task.pages();
  if (preferUser && typeof task.userPage === 'function') {
    let up = null;
    try {
      up = task.userPage();
      if (up && typeof up.then === 'function') up = await up;
    } catch {}
    if (up) {
      const same = managed.find((p) => p.label === up.label);
      if (same) return same;
      try {
        return await task.adopt(up);
      } catch {
        return up;
      }
    }
  }
  if (managed.length > 0) return managed[0];
  // claim/finish(keep) 后没有管理页：adopt 保留下来的 tab（task.page(label) 永远 truthy，不能兜底）
  let tabs = [];
  try { tabs = await task.tabs(); } catch {}
  const kept = tabs.find((t) => t.active) ?? tabs[0];
  if (kept) {
    try {
      return await task.adopt(kept.page);
    } catch {
      return kept.page;
    }
  }
  const err = new Error('TaskSpace 中没有可用标签页（请先 newPage 或保留页面）');
  err.code = 'EGO_PAGE_NOT_FOUND';
  throw err;
}

/** 主入口 */
export async function run(input) {
  const spaceName = input.spaceName || `nl-ego-${Date.now()}`;
  const resuming = input.resume === true || input.takeover === true || input.claim === true;
  // 恢复/接管：按 ownership 恢复已存在的 Space；普通批次按名附着（首启时创建新 Space）
  const task = resuming
    ? await resolveExistingTaskSpace(spaceName, { claim: input.claim === true })
    : await taskSpace(spaceName);
  let page = await selectInitialPage(task, input.takeover === true);

  const ctx = {
    task,
    page,
    getPage: () => page,
    setPage: (p) => { page = p; },
    options: input.options ?? {},
    consoleBuffer: [],
    networkBuffer: [],
    evidence: [],
    consoleErrors: [],
    consoleCapture: false,
    // 跨批次：input.pageAliases 是 {alias: ego label}；本进程内可直接存 Page 对象
    pageAliases: new Map(Object.entries(input.pageAliases ?? {})),
    mockRules: [],
    mockScriptIds: [],
    // 会话级记忆：截图一旦超时，后续步骤不再重试（ego 窗口不可见时每次要 ~15s）
    screenshotUnavailable: false,
    screenshotUnavailableReason: null,
    // 当前页面代际：只统计本代之后收到的 console 事件（防旧页事件跨导航污染）
    pageEpoch: Date.now(),
  };

  // 尽早开启 console 捕获（ego 默认隐藏 console）：必须在导航前开启，
  // 否则页面加载期发生的前端错误（模块缺失/构建错误）不会被 CDP 上报。
  if (input.captureConsole !== false) {
    ctx.consoleCapture = true;
    await page.cdp('egoAutomated.disable').catch(() => undefined);
    await page.cdp('Runtime.enable').catch(() => undefined);
  }

  // 事件泵：统一 drain page.events()（消耗式），供证据/断言/健康检查共用
  let pump = createEventPump(page);
  pump.start();
  ctx.pump = pump;
  const rebindPump = (nextPage) => {
    try { void pump.stop(); } catch {}
    pump = createEventPump(nextPage);
    pump.start();
    ctx.pump = pump;
  };
  ctx.rebindPump = rebindPump;

  // trace（可选）：在整批步骤期间采集，产物写入 evidenceDir/trace.json
  const traceEnabled = Boolean(input.options?.trace);
  if (traceEnabled) {
    await page.cdp('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReturnAsStream' }).catch(() => undefined);
  }

  const results = [];
  let failed = false;

  // 跨批次依赖：会话历史步骤状态（id → status）参与 dependsOn 判定
  const priorStatus = new Map((Array.isArray(input.history) ? input.history : []).map((h) => [h.id, h.status]));
  const statusOf = (id) => {
    const cur = results.find((r) => r.id === id);
    if (cur) return cur.status;
    return priorStatus.get(id);
  };
  const blockedRecord = (step, blockedBy) => ({
    id: step.id,
    action: step.action,
    intent: step.intent ?? '',
    status: 'blocked',
    blockedBy,
    error: {
      name: 'BlockedError',
      code: 'BLOCKED',
      category: 'BLOCKED',
      message: `依赖步骤未通过：${blockedBy}`,
      retryable: false,
    },
    escalation: [],
    durationMs: 0,
  });

  const softFailures = [];
  const steps = input.steps ?? [];
  for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
    const step = steps[stepIndex];
    // blocked：显式依赖（dependsOn: [id...]）的上游未通过（含 blocked / 未知 id）→ 本步阻塞，不执行、不计失败
    const deps = Array.isArray(step.dependsOn) ? step.dependsOn : [];
    const blockedBy = deps.find((id) => statusOf(id) !== 'passed');
    if (blockedBy !== undefined) {
      results.push(blockedRecord(step, blockedBy));
      continue;
    }

    const maxAttempts = Math.max(1, Number(step.retries ?? ctx.options.stepRetries ?? 0) + 1);
    let record = null;
    const retryHistory = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const startedAt = Date.now();
      record = {
        id: step.id,
        action: step.action,
        intent: step.intent ?? '',
        status: 'passed',
        escalation: [],
      };
      try {
        ctx.currentStepId = step.id;
        await executeStep(ctx, step, record);
        record.durationMs = Date.now() - startedAt;
        if (attempt > 1) { record.retries = attempt - 1; record.retryHistory = retryHistory; }
        break;
      } catch (error) {
        record.durationMs = Date.now() - startedAt;
        const classified = classifyError(error);
        record.status = 'failed';
        record.error = classified;
        if (retryHistory.length > 0) { record.retries = retryHistory.length; record.retryHistory = retryHistory; }
        // 步骤级重试：只对「可能瞬时」的错误重试
        if (attempt < maxAttempts && isRetryable(classified, error)) {
          retryHistory.push({ attempt, category: classified.category, message: classified.message });
          await page.waitForTimeout(Math.min(2000, 300 * attempt)).catch(() => undefined);
          continue;
        }
        break;
      }
    }

    {
      if (record?.status === 'failed') {
        if (step.soft === true) {
          record.status = 'soft-failed';
          softFailures.push(record.id);
        } else {
          record.evidence = await collectEvidence(ctx, step).catch(() => null);
          if (record.error?.evidence) {
            record.evidence = { ...(record.evidence ?? {}), business: record.error.evidence };
          }
          failed = true;
        }
      }
      results.push(record);
      if (record?.status === 'failed' && step.soft !== true && input.stopOnFailure !== false) {
        // 失败即停时，把后续依赖失败/阻塞链的步骤标为 blocked（而不是直接丢弃）
        const bad = new Set(results.filter((r) => r.status === 'failed' || r.status === 'blocked').map((r) => r.id));
        let changed = true;
        while (changed) {
          changed = false;
          for (const rest of steps.slice(stepIndex + 1)) {
            if (results.some((r) => r.id === rest.id)) continue;
            const d = Array.isArray(rest.dependsOn) ? rest.dependsOn : [];
            const hit = d.find((id) => bad.has(id));
            if (hit !== undefined) {
              results.push(blockedRecord(rest, hit));
              bad.add(rest.id);
              changed = true;
            }
          }
        }
        break;
      }
      if (record?.status === 'passed' && step.evidence) {
        record.evidence = await collectEvidence(ctx, step).catch(() => null);
      }
      // 录屏帧随步骤推进落盘，避免长时间堆积
      if (ctx.screencast) await drainScreencast(ctx).catch(() => undefined);
    }
  }

  if (traceEnabled) {
    await page.cdp('Tracing.end', {}).catch(() => undefined);
    await dumpTrace(page, ctx.options?.evidenceDir, ctx.pump).catch(() => undefined);
  }

  const summary = {
    spaceId: task.spaceId,
    spaceName,
    page: page.label,
    url: await safe(() => page.url()),
    title: await safe(() => page.title()),
    steps: results,
    // blocked 表示流程未完成验证：不能算通过（避免“整批 blocked 仍绿色”）
    failed: failed || results.some((s) => s.status === 'blocked'),
    blockedCount: results.filter((s) => s.status === 'blocked').length,
    // 软断言失败：不中断执行，但会让用例判为失败（可配置 strictSoft=false 放宽）
    softFailures,
    softFailed: softFailures.length > 0,
    // 会话级证据时间线（跨批次由服务端合并）：console 错误 + 网络摘要 + 对话框
    timeline: buildTimeline(ctx),
    // 别名 → ego 真实 label（跨进程/跨批次可恢复）
    pageAliases: Object.fromEntries(
      [...ctx.pageAliases.entries()].map(([alias, target]) => [alias, typeof target === 'string' ? target : target.label]),
    ),
  };

  try { await pump.stop(); } catch {}

  if (input.finish !== false) {
    // keepPages 可能是 alias（newPage 的 label），解析为 ego label
    const requested = Array.isArray(input.keepPages) ? input.keepPages : [];
    const keep = requested.map((x) => {
      const alias = ctx.pageAliases.get(x);
      if (typeof alias === 'string') return alias;
      if (alias && typeof alias === 'object' && alias.label) return alias.label;
      return x;
    });
    try {
      await task.finish({ keep });
    } catch (error) {
      // 不吞掉关闭失败：写入 summary 供会话/报告记录
      summary.finishError = { message: String(error?.message ?? error), keep };
    }
  }
  return summary;
}

/* ------------------------------------------------------------------ 动作分发 */

async function executeStep(ctx, step, record) {
  const action = step.action;
  const page = ctx.getPage();

  switch (action) {
    // ---------------------------------------------------------------- 导航
    case 'goto':
      await resetConsoleErrors(ctx);
      await page.goto(step.url, { timeout: step.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS });
      return;
    case 'reload':
      await resetConsoleErrors(ctx);
      await page.reload({ timeout: step.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS });
      return;
    case 'goBack':
      await page.evaluate(() => history.back());
      await page.waitForTimeout(step.settleMs ?? 500);
      return;
    case 'goForward':
      await page.evaluate(() => history.forward());
      await page.waitForTimeout(step.settleMs ?? 500);
      return;

    // ---------------------------------------------------------------- 元素交互（带升级）
    case 'click':
    case 'dblclick':
    case 'rightclick':
    case 'hover':
      return interact(ctx, step, record, action);
    case 'check':
      return checkAction(ctx, step, record, true);
    case 'uncheck':
      return checkAction(ctx, step, record, false);

    case 'fill':
      return fillWithVerify(ctx, step, record);
    case 'clear':
      return fillWithVerify(ctx, step, record, '');
    case 'type':
      return typeAction(ctx, step);
    case 'press':
      return pressAction(ctx, step);
    case 'select':
      return selectAction(ctx, step, record);
    case 'focus': {
      const sel = await resolveTarget(page, step.target);
      await page.focus(sel.selector, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
      return;
    }
    case 'blur': {
      const css = await resolveCss(page, step.target);
      await withQuery(page, '(find, raw) => { find(raw)?.blur(); return true; }', css);
      return;
    }
    case 'scrollIntoView': {
      const css = await resolveCss(page, step.target);
      await withQuery(page, '(find, raw) => { find(raw)?.scrollIntoView({ block: "center" }); return true; }', css);
      return;
    }
    case 'dragTo': {
      const from = await resolveTarget(page, step.target);
      const to = await resolveTarget(page, step.targetTo);
      await page.dragAndDrop(from.selector, to.selector, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
      return;
    }
    case 'setInputFiles': {
      const sel = await resolveTarget(page, step.target);
      await page.setInputFiles(sel.selector, step.files);
      return;
    }
    case 'dispatchEvent': {
      const css = await resolveCss(page, step.target);
      await withQuery(page, `(find, a) => {
        const el = find(a.raw);
        if (!el) throw new Error('element not found');
        el.dispatchEvent(new Event(a.type, a.init ?? { bubbles: true }));
        return true;
      }`, { raw: css, type: step.eventType, init: step.eventInit },
      );
      return;
    }

    // ---------------------------------------------------------------- 键盘
    case 'keyboardDown':
      await page.keyboard.down(step.key);
      return;
    case 'keyboardUp':
      await page.keyboard.up(step.key);
      return;
    case 'keyboardPress':
      await page.keyboard.press(step.key);
      return;
    case 'keyboardType':
      await page.keyboard.type(step.value);
      return;
    case 'insertText':
      await page.keyboard.insertText(step.value);
      return;
    case 'paste':
      try {
        await page.keyboard.paste(step.value);
      } catch (error) {
        // 部分平台剪贴板不可用：降级为 insertText（不伪造成功，记录降级）
        await page.keyboard.insertText(step.value);
        record.degraded = { kind: 'paste', fallback: 'insertText', reason: String(error?.message ?? error).slice(0, 160) };
      }
      return;

    // ---------------------------------------------------------------- 鼠标
    case 'mouseMove':
      await page.mouse.move(step.x, step.y);
      return;
    case 'mouseClick':
      await page.mouse.click(step.x, step.y, {
        ...(step.button ? { button: step.button } : {}),
        ...(step.clickCount ? { clickCount: step.clickCount } : {}),
      });
      return;
    case 'mouseDown':
      await page.mouse.move(step.x, step.y);
      await page.mouse.down();
      return;
    case 'mouseUp':
      await page.mouse.move(step.x, step.y);
      await page.mouse.up();
      return;
    case 'mouseWheel':
      await page.mouse.wheel(step.deltaX, step.deltaY);
      return;
    case 'tap':
      await page.cdp('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: step.x, y: step.y }],
      });
      await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return;

    // ---------------------------------------------------------------- 页面
    case 'newPage': {
      const p = await ctx.task.newPage();
      // ego 的 Page.label 是内部标识，不能改写（改了之后按 label 反查会失败）
      if (step.label) ctx.pageAliases.set(step.label, p);
      ctx.setPage(p);
      ctx.rebindPump?.(p);
      await resetConsoleErrors(ctx);
      return;
    }
    case 'switchPage': {
      const all = await ctx.task.pages();
      let hit = null;
      if (step.label) {
        const alias = ctx.pageAliases.get(step.label);
        // 本批次内 alias 是 Page；跨批次恢复后 alias 是 label 字符串
        hit = typeof alias === 'string'
          ? all.find((p) => p.label === alias)
          : alias ?? all.find((p) => p.label === step.label);
      }
      // active:true → 取活动标签（ego tabs）；url → 按 URL 包含匹配
      if (!hit && (step.active || step.url)) {
        const tabs = await ctx.task.tabs().catch(() => []);
        let tab = null;
        if (step.active) tab = tabs.find((t) => t.active);
        if (!tab && step.url) tab = tabs.find((t) => String(t.url ?? '').includes(step.url));
        if (tab) {
          hit = tab.page;
          // 未管理标签无法直接作为 Page 使用：先 adopt
          if (!tab.label) {
            hit = await ctx.task.adopt(tab.page);
          }
        }
      }
      if (!hit) {
    const err = new Error(`标签页不存在：${step.label ?? (step.active ? '(active)' : step.url ?? '')}`);
    err.code = 'LOCATOR_NOT_FOUND';
    throw err;
  }
      // label 作为 alias 统一登记（无论命中已管理页还是 adopt 的页），供 release/closePage 使用
      if (step.label) ctx.pageAliases.set(step.label, hit);
      ctx.setPage(hit);
      ctx.rebindPump?.(hit);
      await resetConsoleErrors(ctx);
      return;
    }
    case 'tabs': {
      // task.tabs() 返回全部标签（含未管理），用于定位 active tab / 用户页
      const tabs = await ctx.task.tabs();
      record.tabs = tabs.map((t) => ({
        label: t.label ?? null,
        active: Boolean(t.active),
        openedBy: t.openedBy ?? null,
        title: t.title ?? null,
        url: t.url ?? null,
        managed: Boolean(t.label),
      }));
      return;
    }
    case 'adopt': {
      // 接管未管理标签：label 既可以是既有 ego label，也可以是 alias（未管理标签没有 label，
      // 此时取 active/未管理标签 adopt 后把 alias 映射到它）
      const tabs = await ctx.task.tabs();
      let target = null;
      if (step.label) {
        const alias = ctx.pageAliases.get(step.label);
        const aliasLabel = typeof alias === 'string' ? alias : alias?.label;
        target = tabs.find((t) => t.label === step.label || (aliasLabel && t.label === aliasLabel)) ?? null;
      }
      if (!target) {
        target = step.active === false
          ? tabs.find((t) => !t.label)
          : (tabs.find((t) => t.active && !t.label) ?? tabs.find((t) => t.active) ?? tabs.find((t) => !t.label));
      }
      if (!target) throw new Error('没有可接管的标签页（tabs 为空或不匹配）');
      let adopted;
      if (target.label) {
        // 已经是管理页：无需 adopt
        adopted = (await ctx.task.pages()).find((p) => p.label === target.label) ?? target.page;
      } else {
        adopted = await ctx.task.adopt(target.page);
      }
      if (step.label) ctx.pageAliases.set(step.label, adopted);
      ctx.setPage(adopted);
      ctx.rebindPump?.(adopted);
      await resetConsoleErrors(ctx);
      record.adopted = { label: adopted.label, url: await safe(() => adopted.url()) };
      return;
    }
    case 'release': {
      // 把标签交还用户（不关闭）；agent 创建的标签 ego 会拒绝，这里先给明确错误
      const alias = ctx.pageAliases.get(step.label);
      const label = typeof alias === 'string' ? alias : alias?.label ?? step.label;
      const tabs = await ctx.task.tabs().catch(() => []);
      const tab = tabs.find((t) => t.label === label || (t.page && t.page.label === label));
      if (tab && tab.openedBy === 'agent') {
        const err = new Error(`release 仅支持用户/未知来源标签；agent 创建的标签请用 closePage 关闭（${label}）`);
        err.code = 'RELEASE_NOT_ALLOWED';
        throw err;
      }
      await ctx.task.release(label);
      record.released = { label };
      return;
    }
    case 'info': {
      record.info = await page.info();
      return;
    }
    case 'closePage': {
      const alias = step.label ? ctx.pageAliases.get(step.label) : null;
      // 跨批次 alias 的值是 ego label 字符串，必须反查 pages()
      const aliasLabel = typeof alias === 'string' ? alias : alias?.label ?? null;
      const pages = await ctx.task.pages();
      const target = (aliasLabel ? pages.find((p) => p.label === aliasLabel) : null)
        ?? (step.label ? pages.find((p) => p.label === step.label) : ctx.getPage());
      if (!target) {
        // 不存在/别名未登记的标签：明确失败，不能静默当成功
        const err = new Error(`关闭失败：标签页不存在（${step.label ?? '(当前页)'}）`);
        err.code = 'LOCATOR_NOT_FOUND';
        throw err;
      }
      await target.close();
      if (step.label) ctx.pageAliases.delete(step.label);
      const rest = await ctx.task.pages();
      if (rest.length > 0) ctx.setPage(rest[0]);
      return;
    }
    case 'screenshot':
      // 截图有已知偶发超时（ego issue #620：窗口从未显示时 captureScreenshot 挂起）。
      // 通用策略：重试一次；仍失败则降级为 DOM 快照 + 明确标记，不让整条用例失败。
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await takeScreenshot(ctx, page, {
            path: step.path,
            fullPage: step.fullPage,
            clip: step.clip,
          }, step.timeoutMs ?? SCREENSHOT_TIMEOUT_MS);
          return;
        } catch (error) {
          if (attempt === 2) {
            if (step.required === true) throw error;
            record.degraded = {
              kind: 'screenshot',
              reason: String(error?.message ?? error).slice(0, 200),
              fallback: 'snapshot',
              hint: 'ego 窗口未显示时 captureScreenshot 会挂起（issue #620）；请保持 ego 窗口可见',
            };
            record.snapshot = await safe(() => page.snapshot());
            return;
          }
          await page.waitForTimeout(500);
        }
      }
      return;
    case 'snapshot': {
      // scope: viewport（默认）| full_page | subtree；subtree 需配合 root（如 "@12"）
      const snapOpts = {};
      if (step.scope) snapOpts.scope = step.scope;
      if (step.root) snapOpts.root = step.root;
      const snap = await page.snapshot(Object.keys(snapOpts).length ? snapOpts : undefined);
      record.snapshot = snap;
      return;
    }
    case 'pdf': {
      const r = await page.cdp('Page.printToPDF', { printBackground: true });
      record.pdfBase64Length = r?.data?.length ?? 0;
      if (step.path) {
        const fs = await import('node:fs/promises');
        await fs.writeFile(step.path, Buffer.from(r.data, 'base64'));
      }
      return;
    }
    case 'mhtml': {
      const r = await page.cdp('Page.captureSnapshot', { format: 'mhtml' });
      if (step.path) {
        const fs = await import('node:fs/promises');
        await fs.writeFile(step.path, r.data, 'utf8');
      }
      return;
    }

    // ---------------------------------------------------------------- 等待
    case 'waitForSelector': {
      const sel = await resolveTarget(page, step.target);
      await page.waitForSelector(sel.selector, {
        state: step.state ?? 'visible',
        timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS,
      });
      return;
    }
    case 'waitForFunction':
      await waitForExpression(page, step.expression, step.argument, {
        timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS,
      });
      return;
    case 'waitForLoadState':
      await page.waitForLoadState(step.state ?? 'load', { timeout: step.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS });
      return;
    case 'waitForTimeout':
      await page.waitForTimeout(step.ms);
      return;
    case 'waitForURL': {
      const timeout = step.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
      const pattern = String(step.pattern);
      // 与 url 断言语义一致：无通配符时按「包含」等待；有 * / ? 时按 glob
      if (/[*?]/.test(pattern)) {
        await page.waitForURL(pattern, { timeout });
      } else {
        await page.waitForFunction((p) => location.href.includes(p), pattern, { timeout });
      }
      return;
    }
    case 'waitForResponse':
    case 'waitForRequest':
      await waitForNetwork(page, step, ctx.pump);
      return;
    case 'waitForDownload': {
      const timeoutMs = step.timeoutMs ?? 30000;
      // 必须先 arm 再触发（download 事件在点击瞬间发出）
      const downloadPromise = page.waitForEvent('download', { timeout: timeoutMs });
      if (step.trigger) {
        const sel = await resolveTarget(page, step.trigger);
        await page.click(sel.selector, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
      }
      const download = await downloadPromise;
      if (step.saveAs) await download.saveAs(step.saveAs);
      record.download = { url: download.url(), filename: download.suggestedFilename(), ...(step.saveAs ? { savedAs: step.saveAs } : {}) };
      return;
    }
    case 'waitForPopup': {
      // 先 arm waitForEvent('popup')（ego 官方推荐），同时轮询 pages/tabs 兜底
      // （兼容「点击已经打开弹窗」的顺序，以及未管理 popup 标签）
      const timeoutMs = step.timeoutMs ?? 10000;
      const current = ctx.getPage();
      const popupPromise = page.waitForEvent('popup', { timeout: timeoutMs }).catch(() => null);
      let settled = false;
      popupPromise.then(() => { settled = true; });
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        // 不 await 同一个 promise 两次：用 settled 标记 + 每轮短暂等待
        let popupPage = null;
        if (settled) popupPage = await popupPromise;
        if (popupPage) {
          let hit = popupPage;
          // 未管理页面：adopt 后才能操作
          const pages = await ctx.task.pages().catch(() => []);
          if (!pages.some((p) => p.label === hit.label)) {
            hit = await ctx.task.adopt(hit).catch(() => hit);
          }
          ctx.setPage(hit);
          ctx.rebindPump?.(hit);
          await resetConsoleErrors(ctx);
          record.popup = { label: hit.label, via: 'event' };
          return;
        }
        const pages = await ctx.task.pages().catch(() => []);
        const fresh = pages.find((p) => p.label !== current.label);
        if (fresh) {
          ctx.setPage(fresh);
          ctx.rebindPump?.(fresh);
          await resetConsoleErrors(ctx);
          record.popup = { label: fresh.label, via: 'pages' };
          return;
        }
        let tabs = [];
        try { tabs = await ctx.task.tabs(); } catch {}
        const unmanaged = tabs.find((t) => !t.label && t.page && t.page.label !== current.label);
        if (unmanaged) {
          const adopted = await ctx.task.adopt(unmanaged.page);
          ctx.setPage(adopted);
          ctx.rebindPump?.(adopted);
          await resetConsoleErrors(ctx);
          record.popup = { label: adopted.label, via: 'tabs-adopt' };
          return;
        }
        await page.waitForTimeout(200);
      }
      const err = new Error('等待弹窗超时');
      err.code = 'TIMEOUT';
      throw err;
    }

    // ---------------------------------------------------------------- 对话框
    case 'acceptDialog': {
      const ok = await page.acceptDialog(step.promptText);
      if (ok === false && step.required !== false) throw new Error('没有待处理的对话框');
      return;
    }
    case 'dismissDialog': {
      const ok = await page.dismissDialog();
      if (ok === false && step.required !== false) throw new Error('没有待处理的对话框');
      return;
    }
    case 'uploadFileChooser': {
      const chooserPromise = page.waitForFileChooser({ timeout: step.timeoutMs ?? 10000 });
      if (step.trigger) {
        const sel = await resolveTarget(page, step.trigger);
        await page.click(sel.selector, { timeout: DEFAULT_ACTION_TIMEOUT_MS });
      }
      const chooser = await chooserPromise;
      await chooser.setFiles(step.files);
      return;
    }

    // ---------------------------------------------------------------- 网络
    case 'mockRoute': {
      ctx.mockRules.push({
        pattern: step.pattern,
        status: step.status ?? 200,
        body: step.body ?? '',
        headers: step.headers ?? {},
      });
      await applyMockRules(ctx, page, ctx.mockRules);
      record.mockEnabled = true;
      return;
    }
    case 'blockURLs': {
      for (const pattern of step.patterns ?? []) ctx.mockRules.push({ pattern, abort: true });
      // 双保险：Network 域负责静态资源，页面内 shim 负责 fetch/XHR（且不阻塞导航）
      await page.cdp('Network.setBlockedURLs', { urls: step.patterns }).catch(() => undefined);
      await applyMockRules(ctx, page, ctx.mockRules);
      record.blocked = step.patterns;
      return;
    }
    case 'unmockRoute': {
      ctx.mockRules = [];
      await applyMockRules(ctx, page, ctx.mockRules);
      await page.cdp('Network.setBlockedURLs', { urls: [] }).catch(() => undefined);
      record.mockEnabled = false;
      return;
    }
    case 'recordNetwork': {
      // 与事件泵共用缓冲（page.events() 是消耗式，直接调用会偷走泵的事件）
      if (ctx.pump) await ctx.pump.flush().catch(() => undefined);
      const events = ctx.pump ? ctx.pump.snapshot('network') : await page.events();
      record.network = normalizeNetwork(events);
      if (step.path) {
        const fs = await import('node:fs/promises');
        await fs.writeFile(step.path, JSON.stringify(record.network, null, 2), 'utf8');
      }
      return;
    }

    // ---------------------------------------------------------------- 存储
    case 'getCookie': {
      record.cookie = await page.evaluate(() => document.cookie);
      return;
    }
    case 'setCookie': {
      // 契约只要求 name/value：未给 domain/url 时按当前页面 URL 设置
      const cookieUrl = step.url ?? (step.domain ? undefined : await safe(() => page.url()));
      await page.cdp('Network.setCookie', {
        name: step.name,
        value: step.value,
        ...(step.domain ? { domain: step.domain } : {}),
        ...(cookieUrl ? { url: cookieUrl } : {}),
        ...(step.path ? { path: step.path } : {}),
        ...(step.httpOnly ? { httpOnly: true } : {}),
        ...(step.secure ? { secure: true } : {}),
        ...(step.sameSite ? { sameSite: step.sameSite } : {}),
      });
      return;
    }
    case 'clearOrigin': {
      const origin = step.origin ?? new URL(await page.url()).origin;
      await page.cdp('Storage.clearDataForOrigin', {
        origin,
        storageTypes: step.storageTypes ?? 'cookies,local_storage,session_storage',
      });
      return;
    }
    case 'getLocalStorage': {
      const origin = step.origin ?? new URL(await page.url()).origin;
      const r = await page.cdp('DOMStorage.getDOMStorageItems', {
        storageId: { securityOrigin: origin, isLocalStorage: true },
      });
      record.localStorage = step.key
        ? Object.fromEntries((r.entries ?? []).filter(([k]) => k === step.key))
        : Object.fromEntries(r.entries ?? []);
      return;
    }
    case 'setLocalStorage': {
      const origin = step.origin ?? new URL(await page.url()).origin;
      await page.cdp('DOMStorage.setDOMStorageItem', {
        storageId: { securityOrigin: origin, isLocalStorage: true },
        key: step.key,
        value: step.value,
      });
      return;
    }
    case 'saveStorageState': {
      const fs = await import('node:fs/promises');
      const origin = step.origin ?? new URL(await page.url()).origin;
      const cookies = await page.evaluate(() => document.cookie);
      const ls = await page.cdp('DOMStorage.getDOMStorageItems', {
        storageId: { securityOrigin: origin, isLocalStorage: true },
      });
      const state = {
        origin,
        cookies,
        localStorage: Object.fromEntries(ls.entries ?? []),
        note: 'ego 原生禁止读取 httpOnly cookie；此状态仅含非 httpOnly 部分',
      };
      await fs.writeFile(step.path, JSON.stringify(state, null, 2), 'utf8');
      return;
    }
    case 'loadStorageState': {
      const fs = await import('node:fs/promises');
      const state = JSON.parse(await fs.readFile(step.path, 'utf8'));
      for (const pair of String(state.cookies ?? '').split(';')) {
        const [name, ...rest] = pair.trim().split('=');
        if (!name) continue;
        await page.cdp('Network.setCookie', {
          name,
          value: rest.join('='),
          domain: new URL(state.origin).hostname,
          path: '/',
        }).catch(() => undefined);
      }
      for (const [key, value] of Object.entries(state.localStorage ?? {})) {
        await page.cdp('DOMStorage.setDOMStorageItem', {
          storageId: { securityOrigin: state.origin, isLocalStorage: true },
          key,
          value: String(value),
        }).catch(() => undefined);
      }
      return;
    }

    // ---------------------------------------------------------------- 仿真
    case 'setViewport':
      await page.cdp('Emulation.setDeviceMetricsOverride', {
        width: step.width,
        height: step.height,
        deviceScaleFactor: step.deviceScaleFactor ?? 1,
        mobile: step.mobile ?? false,
      });
      return;
    case 'setTimezone':
      await page.cdp('Emulation.setTimezoneOverride', { timezoneId: step.timezoneId });
      return;
    case 'setLocale':
      await page.cdp('Emulation.setLocaleOverride', { locale: step.locale });
      return;
    case 'setUserAgent':
      await page.cdp('Emulation.setUserAgentOverride', { userAgent: step.userAgent });
      return;
    case 'setGeolocation':
      await page.cdp('Emulation.setGeolocationOverride', {
        latitude: step.latitude,
        longitude: step.longitude,
        accuracy: step.accuracy ?? 10,
      });
      return;
    case 'setMedia':
      await page.cdp('Emulation.setEmulatedMedia', { media: step.media });
      return;
    case 'setOffline':
      await page.cdp('Network.emulateNetworkConditions', {
        offline: step.offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      return;
    case 'setPermission':
      try {
        await ctx.task.cdp('Browser.setPermission', {
          permission: { name: step.permission },
          setting: step.setting,
          ...(step.origin ? { origin: step.origin } : {}),
        });
      } catch (error) {
        const message = String(error?.message ?? error);
        if (/wasn't found|not found|not supported/i.test(message)) {
          const err = new Error('当前 ego 版本不支持 Browser.setPermission（CDP 面缺失）');
          err.code = 'CAPABILITY_UNAVAILABLE';
          throw err;
        }
        throw error;
      }
      return;
    case 'setClock':
      await page.cdp('Emulation.setVirtualTimePolicy', {
        policy: step.policy,
        ...(step.budget ? { budget: step.budget } : {}),
      });
      return;
    case 'addInitScript':
      await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: step.source });
      return;

    // ---------------------------------------------------------------- 代码与人机
    case 'evaluate':
      record.result = await evalWithArg(page, step.expression, step.argument);
      return;
    case 'fetch': {
      // 页面内认证 fetch：同源 cookie/CORS/service worker 生效，用于数据准备/清理/证据/身份校验
      const options = {
        ...(step.method ? { method: step.method } : {}),
        ...(step.headers ? { headers: step.headers } : {}),
        ...(step.body !== undefined ? { body: step.body } : {}),
        ...(step.timeoutMs ? { timeout: step.timeoutMs } : {}),
      };
      // 二进制响应也可 saveAs；ego 仍返回 {ok,status,statusText,url,headers,savedPath}
      const response = await page.fetch(step.url, step.saveAs ? { ...options, saveAs: step.saveAs } : options);
      const maxBodyBytes = step.maxBodyBytes ?? 20000;
      const body = typeof response?.body === 'string' ? response.body : '';
      const truncated = body.length > maxBodyBytes;
      record.fetch = {
        ok: response?.ok ?? null,
        status: response?.status ?? null,
        statusText: response?.statusText ?? null,
        url: response?.url ?? step.url,
        ...(response?.headers ? { headers: response.headers } : {}),
        ...(step.saveAs ? { savedAs: response?.savedPath ?? step.saveAs } : {}),
        body: truncated ? body.slice(0, maxBodyBytes) : body,
        truncated,
      };
      if (step.expectStatus !== undefined && Number(response?.status) !== Number(step.expectStatus)) {
        const err = new Error(`fetch 状态码不符：期望 ${step.expectStatus}，实际 ${response?.status}（${step.url}）`);
        err.code = 'FETCH_STATUS_MISMATCH';
        throw err;
      }
      return;
    }
    case 'handoff':
      await ctx.task.handOff();
      record.handoff = { reason: step.reason ?? 'manual', at: new Date().toISOString() };
      return;
    case 'waitForControl': {
      const r = await ctx.task.waitForControl({ timeout: step.timeoutMs ?? 600000 });
      record.control = r;
      return;
    }

    // ---------------------------------------------------------------- 稳健性
    case 'waitForHealthy': {
      const health = await waitForHealthy(page, step, ctx);
      record.health = health;
      return;
    }
    case 'reloadUntilHealthy': {
      const attempts = Math.max(1, Number(step.maxAttempts ?? 3));
      const history = [];
      let last = null;
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (attempt > 1) {
          try {
            await page.reload({ timeout: step.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS });
          } catch (error) {
            history.push({ attempt, reload: String(error?.message ?? error).slice(0, 120) });
            continue;
          }
        }
        try {
          last = await waitForHealthy(page, step, ctx);
          history.push({ attempt, ok: true, ...last });
          break;
        } catch (error) {
          history.push({ attempt, ok: false, reason: String(error?.message ?? error).slice(0, 160) });
        }
      }
      record.health = { attempts: history };
      if (!last || last.ok !== true) {
        const err = new Error(`页面在 ${attempts} 次重载后仍未就绪：${JSON.stringify(history.slice(-1))}`);
        err.code = 'PAGE_UNHEALTHY';
        throw err;
      }
      return;
    }

    // ---------------------------------------------------------------- 录屏（视频取证）
    case 'startScreencast': {
      const dir = path.resolve(step.dir);
      fs.mkdirSync(dir, { recursive: true });
      ctx.screencast = { dir, frames: 0 };
      await page.cdp('Page.startScreencast', {
        format: 'jpeg',
        quality: step.quality ?? 60,
        maxWidth: step.maxWidth ?? 1280,
        maxHeight: step.maxHeight ?? 720,
      });
      record.screencast = { dir, started: true };
      return;
    }
    case 'stopScreencast': {
      if (!ctx.screencast) return;
      await drainScreencast(ctx).catch(() => undefined);
      await page.cdp('Page.stopScreencast', {}).catch(() => undefined);
      const manifest = { dir: ctx.screencast.dir, frames: ctx.screencast.frames, stoppedAt: new Date().toISOString() };
      if (manifest.frames === 0) {
        manifest.degraded = {
          kind: 'screencast',
          reason: '未收到录屏帧',
          hint: 'ego 窗口需可见且页面在前台；后台/最小化窗口不产生 screencastFrame',
        };
        record.degraded = manifest.degraded;
      }
      fs.writeFileSync(path.join(ctx.screencast.dir, 'screencast.json'), JSON.stringify(manifest, null, 2), 'utf8');
      record.screencast = manifest;
      ctx.screencast = null;
      return;
    }

    // ---------------------------------------------------------------- 断言
    case 'assert': {
      if (step.assert?.kind === 'visual') {
        // 基线目录由外层注入（options.visualBaselineDir）；缺省放到当前工作目录下 .visual-baselines
        const visual = await runVisualAssertion(
          ctx,
          { ...step, assert: { baselineDir: ctx.options.visualBaselineDir ?? '.visual-baselines', ...step.assert } },
          record,
        );
        record.assertion = visual;
        if (visual.status === 'failed') {
          const err = new AssertionError(visual.message, { kind: 'visual', ...visual });
          throw err;
        }
        return;
      }
      const r = await runAssertion(page, step, { pump: ctx.pump, pageEpoch: ctx.pageEpoch });
      record.assertion = { kind: step.assert.kind, expected: step.assert.expected, actual: r.actual };
      return;
    }

    default:
      throw new Error(`不支持的动作：${action}`);
  }
}

/* ------------------------------------------------------------------ 交互升级 */

/**
 * 交互升级阶梯：
 * R0 语义定位 + DOM 动作
 * R1 语义定位 + 真实鼠标坐标点击
 * R2 可交互祖先/子元素重试
 * R3 键盘（focus + Enter/Space）
 *
 * 触发条件：动作后 `verify` 未通过（如选择未生效、状态未变）。
 */
async function interact(ctx, step, record, action) {
  const page = ctx.getPage();
  const timeout = step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const attempts = [];

  // 无 verify 的点击类动作：用「DOM 变化 / 导航 / 网络 / 目标状态 / 原生回执」做默认效果探测，
  // 避免点了没反应也一路 passed（P1-4）。allowNoEffect:true 可显式放宽。
  const probeEnabled = !step.verify && step.allowNoEffect !== true && ['click', 'rightclick', 'dblclick'].includes(action);
  const withProbe = async (selector, fn, probeTarget = step.target) => {
    const probe = probeEnabled ? await beginEffectProbe(ctx, page, selector, step.effectWindowMs, probeTarget) : null;
    let receipt = null;
    try {
      receipt = await fn();
    } catch (error) {
      // 原生对话框打开时 ego 的 evaluate/click 可能抛错：这是「点击已生效」，不是失败
      if (dialogIsOpen(ctx) || /PageDialogOpened|dialog/i.test(String(error?.message ?? error))) {
        record.dialogOpened = true;
        return { ok: true, nonObservable: false };
      }
      throw error;
    }
    if (receipt) record.receipt = receipt;
    // 原生回执优先：动作本身已观察到 popup/dialog 即视为生效（比 DOM 探针更可靠）
    if (receipt && (receipt.dialog || (Array.isArray(receipt.popups) && receipt.popups.length > 0))) {
      return { ok: true, nonObservable: false };
    }
    if (!probeEnabled) return { ok: await verifyEffect(page, step), nonObservable: false };
    const ok = await probeHasEffect(page, ctx, probe);
    return { ok, nonObservable: Boolean(probe?.nonObservable) };
  };

  // R0: DOM 动作
  const resolved = await resolveTarget(page, step.target);
  record.effectiveLocator = resolved.selector;
  try {
    const r0 = await withProbe(resolved.selector, () => performAction(page, resolved.selector, action, step));
    if (r0.ok) return;
    attempts.push({ round: 'R0', result: 'no-effect' });
    if (r0.nonObservable) {
      // 语义定位无法布设 DOM 探针（如 ref）：只允许 R0 一次，避免重复触发业务动作后再次点击
      record.escalation = attempts;
      const err = new Error(`交互未生效（非 CSS 定位，已避免重复点击）：${action} ${JSON.stringify(step.target)}；可改用 role/css 或设 allowNoEffect:true`);
      err.code = 'ACTION_NO_EFFECT';
      err.attempts = attempts;
      throw err;
    }
  } catch (error) {
    attempts.push({ round: 'R0', result: error.message });
  }

  // 后续升级需要真正的 CSS；role/xpath 等先转成 CSS（打标记）
  const css = await safeCss(page, step.target, resolved);

  // R1: 真实鼠标点击
  if (action === 'click' || action === 'rightclick' || action === 'dblclick' || action === 'check' || action === 'uncheck') {
    const pos = css ? await centerOf(page, css) : null;
    if (pos) {
      try {
        const r1 = await withProbe(`loc=css:${css}`, () => page.mouse.click(pos.x, pos.y, {
          ...(action === 'rightclick' ? { button: 'right' } : {}),
          ...(action === 'dblclick' ? { clickCount: 2 } : {}),
        }));
        if (r1.ok) {
          record.escalation = attempts.concat({ round: 'R1', result: 'ok' });
          return;
        }
        attempts.push({ round: 'R1', result: 'no-effect' });
      } catch (error) {
        attempts.push({ round: 'R1', result: error.message });
      }
    }
  }

  // R2: 可交互祖先
  try {
    const ancestor = css ? await interactiveAncestor(page, css) : null;
    if (ancestor) {
      const r2 = await withProbe(ancestor, () => page.click(ancestor, { timeout }));
      if (r2.ok) {
        record.escalation = attempts.concat({ round: 'R2', result: 'ok' });
        return;
      }
      attempts.push({ round: 'R2', result: 'no-effect' });
    }
  } catch (error) {
    attempts.push({ round: 'R2', result: error.message });
  }

  // R3: 键盘
  try {
    const r3 = await withProbe(resolved.selector, async () => {
      await page.focus(resolved.selector, { timeout });
      await page.keyboard.press('Enter');
    }, step.target);
    if (r3.ok) {
      record.escalation = attempts.concat({ round: 'R3', result: 'ok' });
      return;
    }
    attempts.push({ round: 'R3', result: 'no-effect' });
  } catch (error) {
    attempts.push({ round: 'R3', result: error.message });
  }

  record.escalation = attempts;
  // 根因归类：首轮若明确「匹配 0 个元素」，报 LOCATOR_NOT_FOUND（比 ACTION_NO_EFFECT 更准确、也更不可重试）
  const zeroMatch = attempts.length > 0 && /matched 0 elements|0 elements|未命中|no element/i.test(String(attempts[0].result));
  const err = new Error(
    zeroMatch
      ? `定位未命中（已尝试 ${attempts.length} 轮）：${action} ${JSON.stringify(step.target)}`
      : `交互未生效（已尝试 ${attempts.length} 轮）：${action} ${JSON.stringify(step.target)}；若该交互确实无 DOM/URL 可观测效果，可设 allowNoEffect:true 放宽`,
  );
  err.code = zeroMatch ? 'LOCATOR_NOT_FOUND' : 'ACTION_NO_EFFECT';
  err.attempts = attempts;
  throw err;
}

/** 取得可直接用于 querySelector 的 CSS；失败返回 null */
async function safeCss(page, target, resolved) {
  if (resolved?.css) return resolved.css;
  try {
    return await resolveCss(page, target);
  } catch {
    return null;
  }
}

async function performAction(page, selector, action, step) {
  const timeout = step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  // 返回原生动作回执（ego 的 click/dblclick/hover/dragAndDrop 会返回 receipt，
  // 含 popups/dialog 等即时观测）；无回执时返回 undefined，不影响既有逻辑。
  switch (action) {
    case 'click':
      return page.click(selector, {
        timeout,
        ...(step.button ? { button: step.button } : {}),
        ...(step.clickCount ? { clickCount: step.clickCount } : {}),
      });
    case 'dblclick':
      return page.dblclick(selector, { timeout });
    case 'rightclick':
      return page.click(selector, { timeout, button: 'right' });
    case 'hover':
      return page.hover(selector, { timeout });
    case 'check':
    case 'uncheck':
      return page.click(selector, { timeout });
  }
}

/** 效果校验：只有 step.verify 存在时才判定 */
/** 自 probeStartedAt 起是否出现过原生对话框（打开即视为点击生效） */
function dialogOpenedSince(ctx, startedAt) {
  const events = ctx.pump?.snapshot('dialog') ?? [];
  return events.some((e) => e.method === 'Page.javascriptDialogOpening'
    && (!startedAt || !e._receivedAt || e._receivedAt >= startedAt));
}

/** 当前是否仍有对话框未处理（最后一个 dialog 事件是 opening） */
function dialogIsOpen(ctx) {
  const events = ctx.pump?.snapshot('dialog') ?? [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].method === 'Page.javascriptDialogOpening') return true;
    if (events[i].method === 'Page.javascriptDialogClosed') return false;
  }
  return false;
}

/** 点击前布设效果探针（DOM 变更 / URL / 目标状态 / 对话框 / 新页签） */
async function beginEffectProbe(ctx, page, selector, windowMs, target) {
  let effective = String(selector ?? '');
  let raw = effective.startsWith('loc=css:') ? effective.slice('loc=css:'.length) : effective;
  const isNonCss = (sel) => /^(@|ref=|xpath=|loc=(role|href):)/.test(String(sel ?? ''));
  // 语义定位：先转成标记 CSS 再布探针，避免 R0 已生效却因看不到 DOM 而再次 R1（重复业务动作）
  if (isNonCss(effective) && target) {
    try {
      const css = await resolveCss(page, target);
      effective = `loc=css:${css}`;
      raw = css;
    } catch {}
  }
  const cssLike = isNonCss(effective) ? '' : raw;
  let pagesBefore = 0;
  try { pagesBefore = (await ctx.task.pages()).length; } catch {}
  const base = {
    url: await Promise.resolve(page.url()).catch(() => ''),
    selector: cssLike,
    windowMs,
    startedAt: Date.now(),
    pagesBefore,
    dialogsBefore: (ctx.pump?.snapshot('dialog') ?? []).length,
  };
  if (!cssLike) {
    // 无法布设 DOM 探针（如 ref）：只用 URL/对话框/新页签判定，并禁止后续升级重复点击
    return { ...base, nonObservable: true };
  }
  const url = base.url;
  const ok = await page.evaluate((sel) => {
    try { window.__nlProbe?.obs?.forEach((o) => o.disconnect()); } catch {}
    // 收集主文档 + 同源 iframe + open shadow root，供元素定位与 MutationObserver 使用
    const roots = [];
    const seen = new Set();
    const addRoot = (r) => { if (r && !seen.has(r)) { seen.add(r); roots.push(r); } };
    const walkDoc = (doc, depth) => {
      if (!doc || depth > 4 || seen.has(doc)) return;
      addRoot(doc);
      for (const f of doc.querySelectorAll('iframe, frame')) {
        try { if (f.contentDocument) walkDoc(f.contentDocument, depth + 1); } catch (e) {}
      }
    };
    const walkShadow = (root, depth) => {
      if (!root || depth > 4) return;
      let els;
      try { els = [...root.querySelectorAll('*')]; } catch (e) { return; }
      for (const node of els) {
        if (node.shadowRoot) {
          addRoot(node.shadowRoot);
          walkShadow(node.shadowRoot, depth + 1);
        }
      }
    };
    walkDoc(document, 0);
    const docRoots = roots.slice();
    for (const d of docRoots) walkShadow(d, 0);
    const findEl = (s) => {
      if (!s) return null;
      for (const r of roots) {
        try { const el = r.querySelector(s); if (el) return el; } catch (e) {}
      }
      return null;
    };
    const el = findEl(sel);
    window.__nlProbe = {
      count: 0,
      phase: 'baseline',
      baseline: new WeakSet(),
      url: location.href,
      outer: el ? el.outerHTML : null,
      checked: el && 'checked' in el ? Boolean(el.checked) : null,
      // 非 CSS 选择器无法定位目标：按“未知”处理，避免 connected:false 造成空判生效
      connected: sel ? Boolean(el) : true,
      selector: sel,
      dom: Boolean(sel),
    };
    // 浏览器扩展/注入脚本会在交互后插入节点或改 html data-*；不能算作目标点击生效。
    // 覆盖 crx-*、extension、immersive-translate 等常见注入特征（含自定义标签）。
    const EXT_NAME = /(crx[-_]|extension|immersive[-_]?translate|translate[-_]?popup)/i;
    const nameOf = (n) => n && n.nodeType === 1
      ? `${n.id || ''} ${String(n.className || '')} ${n.tagName || ''}`
      : '';
    const isExtNode = (n) => Boolean(n && n.nodeType === 1 && EXT_NAME.test(nameOf(n)));
    const isWithinExt = (n) => {
      let el = n && n.nodeType === 1 ? n : n?.parentElement;
      let depth = 0;
      while (el && depth < 6) {
        if (isExtNode(el)) return true;
        el = el.parentElement;
        depth += 1;
      }
      return false;
    };
    const isExtAttr = (m) => m.type === 'attributes' && (EXT_NAME.test(String(m.attributeName || '')) || isExtNode(m.target));
    const relevant = (m) => {
      if (isExtNode(m.target) || isExtAttr(m)) return false;
      if (m.type === 'childList') {
        const nodes = [...(m.addedNodes ?? []), ...(m.removedNodes ?? [])];
        if (nodes.length === 0) return true;
        // 文本节点没有 id/class：按父节点是否属于扩展判断
        return nodes.some((n) => (n.nodeType === 1
          ? (!isExtNode(n) && !isWithinExt(n))
          : !isWithinExt(m.target)));
      }
      return true;
    };
    const observers = [];
    const observeTarget = (t) => {
      const o = new MutationObserver((ms) => {
        const p = window.__nlProbe;
        for (const m of ms) {
          if (!relevant(m)) continue;
          if (p.phase === 'baseline') p.baseline.add(m.target);
          else if (!p.baseline.has(m.target)) p.count += 1;
        }
      });
      try {
        o.observe(t, { subtree: true, childList: true, attributes: true, characterData: true });
        observers.push(o);
      } catch (e) {}
    };
    for (const r of roots) {
      if (r.nodeType === 9) observeTarget(r.documentElement);
      else observeTarget(r);
    }
    window.__nlProbe.obs = observers;
    return true;
  }, cssLike).catch(() => false);
  if (!ok) return null;
  // 先观察 300ms，把页面自身定时器/动画变更的节点记入基线，点击后只认「新节点」的变更
  await page.waitForTimeout(300);
  await page.evaluate(() => { if (window.__nlProbe) window.__nlProbe.phase = 'after'; return true; }).catch(() => false);
  return base;
}

/** 效果判定：DOM 变更 / URL 变化 / 网络活动 / 目标状态变化；轮询窗口内任一发生即算生效 */
async function probeHasEffect(page, ctx, probe) {
  if (!probe) return true;
  // 确定性信号：DOM 变更 / URL / 目标状态 / 原生对话框 / 新页签。
  // 不比较网络事件总数——浏览器扩展/后台请求会造成随机命中（flaky）。
  const deadline = Date.now() + (probe.windowMs ?? 1200);
  if (probe.nonObservable) {
    while (Date.now() < deadline) {
      await page.waitForTimeout(150);
      if (dialogOpenedSince(ctx, probe.startedAt) || dialogIsOpen(ctx)) return true;
      try {
        const pagesNow = (await ctx.task.pages()).length;
        if (pagesNow > (probe.pagesBefore ?? 0)) return true;
      } catch {}
      if ((await Promise.resolve(page.url()).catch(() => '')) !== probe.url) return true;
    }
    return false;
  }
  while (Date.now() < deadline) {
    await page.waitForTimeout(150);
    // 1) 原生 confirm/alert/prompt：打开即生效；且此时不能再 evaluate（PageDialogOpenedError）
    if (dialogOpenedSince(ctx, probe.startedAt)) return true;
    // 2) target=_blank / window.open：页面数增加即生效
    try {
      const pagesNow = (await ctx.task.pages()).length;
      if (pagesNow > (probe.pagesBefore ?? 0)) return true;
    } catch {}
    if (dialogIsOpen(ctx)) return true;
    const state = await withQuery(page, `(find, sel) => {
      const p = window.__nlProbe;
      if (!p) return null;
      const el = find(sel);
      return {
        count: p.dom ? p.count : 0,
        dom: Boolean(p.dom),
        url: location.href,
        startUrl: p.url,
        outer: el ? el.outerHTML : null,
        startOuter: p.outer,
        checked: el && 'checked' in el ? Boolean(el.checked) : null,
        startChecked: p.checked,
        connected: el ? true : p.connected,
      };
    }`, String(probe.selector ?? '')).catch((error) => {
      // evaluate 被对话框/导航打断：按「可能生效」处理，避免误杀（真实无效点击仍会走升级）
      if (/PageDialogOpened|dialog/i.test(String(error?.message ?? error))) return { dialogError: true };
      return null;
    });
    if (state?.dialogError) return true;
    if (!state) {
      // 页面在导航：URL 变了就是生效
      if ((await Promise.resolve(page.url()).catch(() => '')) !== probe.url) return true;
      continue;
    }
    if (state.dom && state.count > 0) return true;
    if (state.url !== state.startUrl) return true;
    if (state.outer !== state.startOuter) return true;
    if (state.startChecked !== null && state.checked !== state.startChecked) return true;
    if (state.connected === false) return true;
  }
  return false;
}

async function verifyEffect(page, step) {
  if (!step.verify) return true;
  const deadline = Date.now() + (step.verify.timeoutMs ?? 1500);
  while (Date.now() < deadline) {
    if (await checkVerify(page, step.verify)) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

async function checkVerify(page, verify) {
  if (verify.kind === 'selector') {
    const css = await resolveCss(page, verify.target).catch(() => null);
    if (!css) return false;
    return page.evaluate((raw) => !!document.querySelector(raw), css);
  }
  if (verify.kind === 'text') {
    const css = await resolveCss(page, verify.target).catch(() => null);
    if (!css) return false;
    return page.evaluate(
      ({ raw, text }) => (document.querySelector(raw)?.innerText ?? '').includes(text),
      { raw: css, text: verify.text },
    );
  }
  if (verify.kind === 'value') {
    const css = await resolveCss(page, verify.target).catch(() => null);
    if (!css) return false;
    return page.evaluate(
      ({ raw, value }) => document.querySelector(raw)?.value === value,
      { raw: css, value: verify.value },
    );
  }
  if (verify.kind === 'url') return page.url().then((u) => u.includes(verify.text));
  if (verify.kind === 'predicate') return page.evaluate(verify.expression, verify.argument);
  return true;
}

async function centerOf(page, css) {
  const raw = css?.startsWith('loc=css:') ? css.slice('loc=css:'.length) : css;
  if (!raw) return null;
  return withQuery(page, `(find, selector) => {
    const el = find(selector);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    let x = r.x + r.width / 2;
    let y = r.y + r.height / 2;
    // 逐层换算到顶层视口坐标：page.mouse.click 派发的是顶层 CDP 坐标
    let win = el.ownerDocument?.defaultView;
    let guard = 0;
    while (win && win !== window && guard < 10) {
      guard += 1;
      let frameEl = null;
      try { frameEl = win.frameElement; } catch (e) { return null; } // 跨域无法换算
      if (!frameEl) return null;
      const fr = frameEl.getBoundingClientRect();
      // fr 是（可能被 transform 缩放的）边框盒；offsetWidth/Height 是未缩放的布局尺寸。
      // 内容区原点 = 边框盒左上 + (border + padding) × scale，不能用未缩放的 border 直接减。
      let cs;
      try { cs = win.getComputedStyle(frameEl); } catch (e) { return null; }
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const pl = parseFloat(cs.paddingLeft) || 0;
      const pt = parseFloat(cs.paddingTop) || 0;
      const layoutW = frameEl.offsetWidth || 0;
      const layoutH = frameEl.offsetHeight || 0;
      const scaleX = layoutW ? fr.width / layoutW : 1;
      const scaleY = layoutH ? fr.height / layoutH : 1;
      x = fr.x + (bl + pl) * scaleX + x * scaleX;
      y = fr.y + (bt + pt) * scaleY + y * scaleY;
      win = frameEl.ownerDocument?.defaultView;
    }
    if (win !== window) return null;
    return { x: Math.round(x), y: Math.round(y) };
  }`, raw);
}

async function interactiveAncestor(page, css) {
  const raw = css?.startsWith('loc=css:') ? css.slice('loc=css:'.length) : css;
  if (!raw) return null;
  return withQuery(page, `(find, selector) => {
    const el = find(selector);
    const hit = el?.closest('button,a,[role="button"],label,[onclick]');
    if (!hit) return null;
    const token = 'anc' + Date.now().toString(36);
    hit.setAttribute('data-nltest', token);
    return 'loc=css:[data-nltest="' + token + '"]';
  }`, raw);
}

/* ------------------------------------------------------------------ 其它动作 */

async function fillWithVerify(ctx, step, record, forcedValue) {
  const page = ctx.getPage();
  const value = forcedValue !== undefined ? forcedValue : step.value ?? '';
  const sel = await resolveTarget(page, step.target);
  record.effectiveLocator = sel.selector;
  await page.fill(sel.selector, value, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });

  if (step.verify !== false) {
    const css = sel.css ?? (sel.selector.startsWith('loc=css:') ? sel.selector.slice('loc=css:'.length) : null);
    if (css) {
      const readValue = () => withQuery(page, '(find, raw) => { const el = find(raw); return el ? el.value : null; }', css);
      const actual = await readValue();
      if (String(actual ?? '') !== String(value)) {
        // 升级：聚焦 + 全选 + 逐字输入
        record.escalation = [{ round: 'R0', result: 'value-mismatch' }];
        await page.focus(sel.selector, { timeout: 3000 });
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type(value);
        const retry = await readValue();
        if (String(retry ?? '') !== String(value)) {
          const err = new Error(`填充未生效：expected=${JSON.stringify(value)} actual=${JSON.stringify(retry)}`);
          err.code = 'ACTION_NO_EFFECT';
          throw err;
        }
        record.escalation.push({ round: 'R1', result: 'ok' });
      }
    }
  }
}

async function typeAction(ctx, step) {
  const page = ctx.getPage();
  if (step.target) {
    const sel = await resolveTarget(page, step.target);
    await page.focus(sel.selector, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
  }
  await page.keyboard.type(step.value);
}

async function pressAction(ctx, step) {
  const page = ctx.getPage();
  if (step.target) {
    const sel = await resolveTarget(page, step.target);
    await page.press(sel.selector, step.key, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
  } else {
    await page.keyboard.press(step.key);
  }
}

async function selectAction(ctx, step, record) {
  const page = ctx.getPage();
  const sel = await resolveTarget(page, step.target);
  await page.selectOption(sel.selector, step.value, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
}

/**
 * 视觉断言（运行时侧）。
 *
 * 执行器只负责「截图 + 读写基线文件 + 返回差异数据」；
 * 像素比对由外层（Node 侧 core/visual.mjs）完成 —— 运行时内不引入 zlib 依赖链。
 */
async function runVisualAssertion(ctx, step, record) {
  const page = ctx.getPage();
  const a = step.assert;
  const fs = await import('node:fs/promises');
  const path = await import('node:path');

  const dir = a.baselineDir;
  if (!dir) {
    const err = new Error('visual 断言缺少 baselineDir（由执行器注入）');
    err.code = 'VISUAL_INVALID';
    throw err;
  }
  const safeName = String(a.name).replace(/[^\w一-龥-]+/g, '-');
  const baselineFile = path.join(dir, safeName + '.png');
  const actualFile = path.join(dir, safeName + '.actual.png');

  // 截图（失败重试一次，规避 ego issue #620）
  let png = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      png = await takeScreenshot(ctx, page, { clip: a.clip, fullPage: a.fullPage });
      break;
    } catch (error) {
      if (attempt === 2) {
        const err = new Error('视觉断言截图失败：' + String(error?.message ?? error).slice(0, 160));
        err.code = 'VISUAL_CAPTURE_FAILED';
        throw err;
      }
      await page.waitForTimeout(500);
    }
  }

  // ego 的 screenshot({path}) 返回路径；无 path 时写入临时目录，读回字节
  let bytes;
  if (typeof png === 'string') {
    bytes = await fs.readFile(png);
  } else if (Buffer.isBuffer(png)) {
    bytes = png;
  } else {
    const err = new Error('截图未返回可读字节：' + typeof png);
    err.code = 'VISUAL_CAPTURE_FAILED';
    throw err;
  }

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(actualFile, bytes);

  const baselineExists = await fs.stat(baselineFile).then(() => true).catch(() => false);
  if (!baselineExists) {
    if (a.update === true) {
      await fs.writeFile(baselineFile, bytes);
      return { status: 'created', name: a.name, baselineFile, actualFile, message: '已创建基线' };
    }
    return { status: 'missing', name: a.name, baselineFile, actualFile, message: '基线不存在（可用 update:true 创建）' };
  }

  // 把比对交给外层：这里返回路径，外层 runner 会调用 core/visual 计算
  return { status: 'compare', name: a.name, baselineFile, actualFile, maxDiffRatio: a.maxDiffRatio ?? 0, threshold: a.threshold ?? 0.1 };
}

async function waitForNetwork(page, step, pump) {
  const deadline = Date.now() + (step.timeoutMs ?? 10000);
  const pattern = new RegExp(step.pattern);
  while (Date.now() < deadline) {
    if (pump) await pump.flush();
    const events = pump ? pump.snapshot('network') : await page.events();
    const method = step.action === 'waitForRequest' ? 'Network.requestWillBeSent' : 'Network.responseReceived';
    const hit = events.find((e) => e.method === method && pattern.test(
      step.action === 'waitForRequest' ? e.params?.request?.url ?? '' : e.params?.response?.url ?? '',
    ));
    if (hit) return;
    await page.waitForTimeout(150);
  }
  const err = new Error(`等待网络事件超时：${step.pattern}`);
  err.code = 'TIMEOUT';
  throw err;
}

/**
 * 页面健康检查（前端无关）。
 *
 * 判定条件（全部满足才算健康）：
 * - 未命中 errorPatterns（默认含常见渲染错误文案）；
 * - readyTarget 若给出：该元素可见；
 * - readyExpression 若给出：页面表达式为真；
 * - minRows 若给出：rowSelector 匹配数量 ≥ minRows。
 */
async function waitForHealthy(page, step, ctx) {
  const timeoutMs = step.timeoutMs ?? 15000;
  const deadline = Date.now() + timeoutMs;
  const errorPatterns = step.errorPatterns ?? ['微应用渲染错误', '渲染错误', '页面加载失败', 'Failed to load'];
  const consoleErrorPatterns = step.consoleErrorPatterns ?? [
    'Cannot find module',
    'Failed to resolve module',
    'ChunkLoadError',
    'Loading chunk',
    'Uncaught SyntaxError',
  ];
  let last = null;

  // 导航后先等一个完整泵周期，避免旧页事件与 frameNavigated 的到达顺序未稳定就判定
  if (ctx?.pump?.settle) await ctx.pump.settle().catch(() => undefined);

  // console 捕获已在执行器启动时开启（必须早于导航）；这里只读取累积错误
  const captureConsole = step.captureConsole !== false;

  while (Date.now() < deadline) {
    const state = await page.evaluate(
      ({ patterns, rowSelector, minRows }) => {
        const text = document.body?.innerText ?? '';
        const errorHit = patterns.find((p) => text.includes(p)) ?? null;
        const rowCount = rowSelector ? document.querySelectorAll(rowSelector).length : null;
        return {
          errorHit,
          rowCount,
          minRowsOk: minRows === undefined || minRows === null ? null : (rowCount ?? 0) >= Number(minRows),
          bodyLength: text.length,
        };
      },
      { patterns: errorPatterns, rowSelector: step.rowSelector, minRows: step.minRows },
    );

    let readyOk = true;
    if (step.readyTarget) {
      try {
        const css = await resolveCss(page, step.readyTarget);
        readyOk = await withQuery(page, `(find, raw) => {
          const el = find(raw);
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
        }`, css);
      } catch {
        readyOk = false;
      }
    }
    let exprOk = true;
    if (step.readyExpression) {
      exprOk = await evalWithArg(page, step.readyExpression, step.readyArgument).catch(() => false);
    }

    // 识别前端模块/构建错误（比「渲染错误」文案更精确的根因）
    // 从执行器启动时累积的 console 错误里找（覆盖导航期错误）
    let consoleError = null;
    if (captureConsole) {
      if (ctx?.pump) await ctx.pump.flush();
      const events = ctx?.pump ? ctx.pump.snapshot('console') : await page.events().catch(() => []);
      const epoch = ctx?.pageEpoch ?? 0;
      const seq = ctx?.pump?.navSeq?.();
      const fresh = events
        .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error')
        // 只认本页代际之后收到的事件（_receivedAt 由事件泵写入）
        .filter((e) => !e._receivedAt || e._receivedAt >= epoch)
        // 且必须属于最近一次主帧导航之后的代际（旧页迟到事件带的是旧 _navSeq）
        .filter((e) => seq === undefined || e._navSeq === undefined || e._navSeq === seq)
        .map((e) => (e.params?.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '));
      if (ctx) ctx.consoleErrors.push(...fresh);
      const pool = ctx ? ctx.consoleErrors : fresh;
      const hits = pool.filter((text) => consoleErrorPatterns.some((p) => text.includes(p)));
      if (hits.length > 0) consoleError = hits[hits.length - 1].slice(0, 300);
    }

    last = { ...state, readyOk, exprOk, consoleError };
    const ok = !state.errorHit && !consoleError && readyOk && exprOk && state.minRowsOk !== false;
    if (ok) return { ok: true, ...last };
    await page.waitForTimeout(250);
  }
  const err = new Error(
    '页面未就绪（' + timeoutMs + 'ms）：' + JSON.stringify(last) +
      (last?.consoleError ? '；前端错误：' + last.consoleError : ''),
  );
  err.code = last?.consoleError ? 'FRONTEND_MODULE_ERROR' : 'PAGE_UNHEALTHY';
  err.consoleError = last?.consoleError ?? null;
  throw err;
}

/* ------------------------------------------------------------------ 证据与分类 */

export const SCREENSHOT_TIMEOUT_MS = 5000;

/** ego 的 screenshot 只接受这些字段；传 timeout 会在参数校验阶段直接报错 */
const SCREENSHOT_OPTION_KEYS = ['path', 'fullPage', 'clip', 'scale', 'raw'];

export function screenshotOptions(input = {}) {
  const out = {};
  for (const key of SCREENSHOT_OPTION_KEYS) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  return out;
}

/** 截图统一入口：5s race 兜底；一旦真实超时，本批后续截图直接失败 */
export async function takeScreenshot(ctx, page, options = {}, timeoutMs = SCREENSHOT_TIMEOUT_MS) {
  if (ctx.screenshotUnavailable) {
    const err = new Error(`截图不可用：${ctx.screenshotUnavailableReason ?? '先前已超时'}`);
    err.code = 'SCREENSHOT_UNAVAILABLE';
    throw err;
  }
  let timer = null;
  try {
    return await Promise.race([
      page.screenshot(screenshotOptions(options)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`截图超时（${timeoutMs}ms）：ego 窗口可能未显示（issue #620）`);
          err.code = 'TIMEOUT';
          err.__nlScreenshotTimeout = true;
          reject(err);
        }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } catch (error) {
    const message = String(error?.message ?? error);
    // 参数错误（unknown option）不是窗口不可见，不能污染会话记忆
    const invalidOption = /unknown option|received unknown|invalid option/i.test(message);
    const hung = error?.__nlScreenshotTimeout === true
      || (/timed out|timeout exceeded|captureScreenshot|screenshot.*hang/i.test(message) && !invalidOption);
    if (!invalidOption && hung) {
      ctx.screenshotUnavailable = true;
      ctx.screenshotUnavailableReason = message.slice(0, 200);
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function collectEvidence(ctx, step) {
  const page = ctx.getPage();
  const evidence = {};
  evidence.url = await safe(() => page.url());
  evidence.title = await safe(() => page.title());
  evidence.snapshot = await safe(() => page.snapshot());
  // 失败截图（默认开启；ego 窗口未显示时会挂起 → 一次超时后本批不再重试）
  if (ctx.options?.evidenceScreenshot === false) {
    evidence.screenshot = null;
    evidence.screenshotSkipped = 'disabled by options.evidenceScreenshot=false';
  } else {
    evidence.screenshot = await captureEvidenceScreenshot(ctx).catch(() => null);
  }
  evidence.interactive = await safe(() =>
    page.evaluate(() =>
      [...document.querySelectorAll('button,a,input,select,textarea,[role="button"],[role="menuitem"]')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .slice(0, 80)
        .map((el) => ({
          tag: el.tagName,
          text: (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40),
          id: el.id || null,
          name: el.name || null,
          role: el.getAttribute('role') || null,
        })),
    ),
  );
  if (ctx?.pump) await ctx.pump.flush().catch(() => undefined);
  evidence.console = await safe(async () => {
    const events = ctx?.pump ? ctx.pump.snapshot('console') : await page.events();
    return events
      .filter((e) => e.method === 'Runtime.consoleAPICalled')
      .map((e) => ({ type: e.params?.type, text: (e.params?.args ?? []).map((a) => a.value ?? '').join(' ') }));
  });
  evidence.network = await safe(async () => {
    const events = ctx?.pump ? ctx.pump.snapshot('network') : await page.events();
    return normalizeNetwork(events);
  });
  // 落盘（方案 §6.1）：evidenceDir 存在时，把证据写成文件，返回值里带文件路径
  if (ctx.options?.evidenceDir) {
    evidence.files = await persistEvidenceFiles(ctx.options.evidenceDir, step, evidence).catch(() => null);
  }
  return evidence;
}

/** 失败截图：成功返回 {path} 或 {bytesLength}；失败返回 null（降级） */
async function captureEvidenceScreenshot(ctx) {
  const page = ctx.getPage();
  const dir = ctx.options?.evidenceDir;
  const targetPath = dir ? path.join(dir, `screenshot-${sanitizeName(ctx.currentStepId ?? 'step')}.png`) : null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const out = await takeScreenshot(ctx, page, { path: targetPath ?? undefined });
      if (typeof out === 'string' && fs.existsSync(out)) return { path: out, bytes: fs.statSync(out).size };
      return { inline: true };
    } catch {
      if (attempt === 2) return null;
      await page.waitForTimeout(400).catch(() => undefined);
    }
  }
  return null;
}

/** 把证据写成文件：snapshot.yml / console.txt / network.json / interactive.json */
async function persistEvidenceFiles(dir, step, evidence) {
  const fsMod = fs;
  const fsPath = path;
  fsMod.mkdirSync(dir, { recursive: true });
  const base = sanitizeName(step?.id ?? 'step');
  const files = {};
  if (typeof evidence.snapshot === 'string') {
    const f = fsPath.join(dir, `snapshot-${base}.yml`);
    fsMod.writeFileSync(f, evidence.snapshot, 'utf8');
    files.snapshot = f;
  }
  if (Array.isArray(evidence.console)) {
    const f = fsPath.join(dir, `console-${base}.txt`);
    fsMod.writeFileSync(f, evidence.console.map((c) => `[${c.type}] ${c.text}`).join('\n'), 'utf8');
    files.console = f;
  }
  if (Array.isArray(evidence.network)) {
    const f = fsPath.join(dir, `network-${base}.json`);
    fsMod.writeFileSync(f, JSON.stringify(evidence.network, null, 2), 'utf8');
    files.network = f;
  }
  if (Array.isArray(evidence.interactive)) {
    const f = fsPath.join(dir, `interactive-${base}.json`);
    fsMod.writeFileSync(f, JSON.stringify(evidence.interactive, null, 2), 'utf8');
    files.interactive = f;
  }
  if (evidence.screenshot?.path) files.screenshot = evidence.screenshot.path;
  return files;
}

/** 导出 trace（Tracing.start/end + IO.read），写 evidenceDir/trace.json */
async function dumpTrace(page, evidenceDir, pump) {
  const deadline = Date.now() + 5000;
  let stream = null;
  while (Date.now() < deadline) {
    const events = pump ? (await pump.flush(), pump.snapshot('trace')) : await page.events().catch(() => []);
    const done = events.find((e) => e.method === 'Tracing.tracingComplete');
    if (done) { stream = done.params?.stream ?? null; break; }
    await page.waitForTimeout(150).catch(() => undefined);
  }
  if (!stream) return null;
  let text = '';
  for (let i = 0; i < 50; i += 1) {
    const r = await page.cdp('IO.read', { handle: stream, size: 500000 }).catch(() => null);
    if (!r) break;
    text += r.data ?? '';
    if (r.eof) break;
  }
  if (!text) return null;
  if (!evidenceDir) return { bytes: text.length };
  fs.mkdirSync(evidenceDir, { recursive: true });
  const file = path.join(evidenceDir, 'trace.json');
  fs.writeFileSync(file, text, 'utf8');
  return { path: file, bytes: text.length };
}

/** 把事件泵里的录屏帧写盘并 ack */
async function drainScreencast(ctx) {
  const pump = ctx.pump;
  if (!pump || !ctx.screencast) return;
  await pump.flush().catch(() => undefined);
  const frames = pump.snapshot('screencast');
  if (frames.length === 0) return;
  pump.clear('screencast');
  const page = ctx.getPage();
  for (const frame of frames) {
    const data = frame.params?.data;
    const sessionId = frame.params?.sessionId;
    if (data) {
      ctx.screencast.frames += 1;
      const name = `frame-${String(ctx.screencast.frames).padStart(5, '0')}.jpg`;
      fs.writeFileSync(path.join(ctx.screencast.dir, name), Buffer.from(data, 'base64'));
    }
    if (sessionId !== undefined) {
      await page.cdp('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
    }
  }
}

function sanitizeName(name) {
  return String(name).replace(/[^\w一-龥-]+/g, '-').slice(0, 40) || 'step';
}

/**
 * 导航/切页前重置 console 基线。
 * 关键：先 flush 把上一页尚未 drain 的事件排空，再清空并推进 pageEpoch；
 * 仅清缓冲（旧实现）会与 120ms 的泵周期竞态，导致旧页错误漏进新页。
 */
async function resetConsoleErrors(ctx) {
  try { await ctx.pump?.flush(); } catch {}
  ctx.consoleErrors.length = 0;
  ctx.pump?.clear('console');
  ctx.pageEpoch = Date.now();
}

/** check / uncheck：先读状态，必要时再点；点完必须校验状态 */
async function readCheckedState(page, css) {
  // 走 withQuery：穿透同源 iframe 与 open shadow root（shadow 内 checkbox 不再误判 null）
  return withQuery(page, `(find, raw) => {
    const el = find(raw);
    if (!el) return null;
    if (el.type === 'checkbox' || el.type === 'radio') return Boolean(el.checked);
    const aria = el.getAttribute('aria-checked');
    if (aria !== null) return aria === 'true';
    return el.classList.contains('is-checked') || el.classList.contains('checked');
  }`, css);
}

async function checkAction(ctx, step, record, desired) {
  const page = ctx.getPage();
  const css = await resolveCss(page, step.target);
  record.effectiveLocator = `loc=css:${css}`;
  const read = () => readCheckedState(page, css);

  const before = await read();
  if (before === desired) {
    record.noop = true;
    return;
  }
  try {
    await page.click(`loc=css:${css}`, { timeout: step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS });
  } catch {
    // 隐藏 input：点它的 label / 可交互祖先（同样穿透 shadow root）
    await withQuery(page, `(find, raw) => {
      const el = find(raw);
      const hit = el?.closest('label') ?? el?.parentElement;
      if (hit) hit.click();
      return true;
    }`, css);
  }
  await page.waitForTimeout(120);
  const after = await read();
  if (after !== desired) {
    const err = new Error(`勾选状态未生效：期望 ${desired}，实际 ${after}`);
    err.code = 'ACTION_NO_EFFECT';
    throw err;
  }
}

/**
 * 页面内 mock/block：覆盖 fetch 与 XMLHttpRequest。
 *
 * 为什么不用 CDP Fetch：`Fetch.enable` 会暂停所有请求，而 goto/evaluate 在飞行中时
 * `page.cdp()` 无法派发 continue，导致导航死锁。页面内 shim 同步生效，不影响导航。
 * 规则同时通过 addScriptToEvaluateOnNewDocument 注入，导航后仍有效。
 */
function installMockRules(rules) {
  window.__nlMockRules = rules || [];
  if (window.__nlMockInstalled) return true;
  window.__nlMockInstalled = true;
  const globToRe = (p) => new RegExp('^' + String(p)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.') + '$');
  const match = (url) => {
    let abs = String(url);
    try { abs = new URL(abs, location.href).href; } catch (e) {}
    return (window.__nlMockRules || []).find((r) => {
      try { return globToRe(r.pattern).test(abs); } catch (e) { return abs.indexOf(String(r.pattern)) >= 0; }
    });
  };
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      const rule = match(url);
      if (rule && rule.abort) return Promise.reject(new TypeError('Failed to fetch (blocked by nl-ego-test)'));
      if (rule) {
        const body = rule.body == null ? '' : String(rule.body);
        const headers = Object.assign({ 'content-type': 'application/json' }, rule.headers || {});
        return Promise.resolve(new Response(body, { status: rule.status || 200, headers }));
      }
      return origFetch.call(this, input, init);
    };
  }
  const OrigXHR = window.XMLHttpRequest;
  if (OrigXHR) {
    const origOpen = OrigXHR.prototype.open;
    const origSend = OrigXHR.prototype.send;
    OrigXHR.prototype.open = function (method, url) {
      this.__nlUrl = url;
      return origOpen.apply(this, arguments);
    };
    OrigXHR.prototype.send = function () {
      const rule = match(this.__nlUrl || '');
      if (!rule) return origSend.apply(this, arguments);
      const xhr = this;
      setTimeout(function () {
        const def = (k, v) => { try { Object.defineProperty(xhr, k, { value: v, configurable: true }); } catch (e) {} };
        if (rule.abort) {
          def('readyState', 4); def('status', 0); def('statusText', '');
          xhr.dispatchEvent(new Event('readystatechange'));
          xhr.dispatchEvent(new Event('error'));
          xhr.dispatchEvent(new Event('loadend'));
          return;
        }
        const text = rule.body == null ? '' : String(rule.body);
        def('readyState', 4); def('status', rule.status || 200); def('statusText', 'OK');
        def('responseText', text); def('response', text);
        xhr.dispatchEvent(new Event('readystatechange'));
        xhr.dispatchEvent(new Event('load'));
        xhr.dispatchEvent(new Event('loadend'));
      }, 0);
      return undefined;
    };
  }
  return true;
}

/** 在当前页安装/更新规则，并注入到后续导航（旧注入脚本先移除，避免累积） */
async function applyMockRules(ctx, page, rules) {
  await page.evaluate(installMockRules, rules).catch(() => undefined);
  for (const identifier of ctx.mockScriptIds ?? []) {
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => undefined);
  }
  ctx.mockScriptIds = [];
  const source = `(${installMockRules.toString()})(${JSON.stringify(rules)});`;
  const added = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source }).catch(() => null);
  const identifier = added?.identifier ?? added?.result?.identifier;
  if (identifier) ctx.mockScriptIds.push(identifier);
}

function normalizeNetwork(events) {
  return events
    .filter((e) => ['Network.requestWillBeSent', 'Network.responseReceived', 'Network.loadingFailed'].includes(e.method))
    .map((e) => {
      if (e.method === 'Network.requestWillBeSent') {
        return { type: 'request', url: e.params?.request?.url, method: e.params?.request?.method, ts: e.params?.timestamp };
      }
      if (e.method === 'Network.responseReceived') {
        return { type: 'response', url: e.params?.response?.url, status: e.params?.response?.status, mime: e.params?.response?.mimeType, ts: e.params?.timestamp };
      }
      return { type: 'failed', requestId: e.params?.requestId, error: e.params?.errorText, ts: e.params?.timestamp };
    });
}

/** 可重试的错误分类（方案 P1-4：与 ego 的 transient/permanent 对齐） */
export const RETRYABLE_CATEGORIES = new Set(['TIMEOUT', 'NAVIGATION', 'NETWORK', 'PAGE_UNHEALTHY']);

export function isRetryable(classified, rawError) {
  // ego 自带 transient 标记优先
  if (rawError && rawError.transient === true) return true;
  if (rawError && rawError.transient === false) return false;
  return RETRYABLE_CATEGORIES.has(classified?.category);
}

export function classifyError(error) {
  const message = String(error?.message ?? error);
  const code = error?.error_code || error?.code;
  const base = { name: error?.name, code, message };
  // 保留断言附带的结构化证据（如业务断言的最近接口响应），不要被分类结果丢弃
  const extra = {};
  if (error?.evidence !== undefined) extra.evidence = error.evidence;
  for (const key of ['expected', 'actual', 'kind']) {
    if (error?.[key] !== undefined) extra[key] = error[key];
  }

  if (code === 'ASSERTION_MISMATCH' || error instanceof AssertionError) return { ...base, ...extra, category: 'ASSERTION_MISMATCH', retryable: false };
  if (code === 'LOCATOR_NOT_FOUND' || code === 'LOCATOR_NTH_OUT_OF_RANGE' || /matched 0 elements|全部候选均未命中/.test(message)) return { ...base, ...extra, category: 'LOCATOR_NOT_FOUND', retryable: false };
  if (code === 'LOCATOR_AMBIGUOUS' || /matched \d+ elements|多命中/.test(message)) return { ...base, ...extra, category: 'LOCATOR_AMBIGUOUS', retryable: false };
  if (code === 'ACTION_NO_EFFECT') return { ...base, category: 'ACTION_NO_EFFECT', retryable: false };
  if (code === 'FETCH_STATUS_MISMATCH') return { ...base, category: 'FETCH_STATUS_MISMATCH', retryable: false };
  if (code === 'RELEASE_NOT_ALLOWED') return { ...base, category: 'BUSINESS_RULE', retryable: false };
  // ego 页面挂起 / evaluate 安全超时：与普通等待超时区分，提示可能需要重载
  if (code === 'EGO_PAGE_UNRESPONSIVE' || /EGO_PAGE_UNRESPONSIVE/.test(message)) {
    return { ...base, category: 'PAGE_UNRESPONSIVE', retryable: false };
  }
  if (code === 'EGO_PAGE_EVALUATION_TIMED_OUT' || /EGO_PAGE_EVALUATION_TIMED_OUT/.test(message)) {
    return { ...base, category: 'PAGE_UNRESPONSIVE', retryable: false };
  }
  if (code === 'CAPABILITY_UNAVAILABLE' || /wasn't found|not supported by this ego|CDP 面缺失/i.test(message)) {
    return { ...base, category: 'CAPABILITY_UNAVAILABLE', retryable: false };
  }
  // 前端模块/构建错误优先判定（比「页面未就绪」更精确，属系统缺陷）
  if (code === 'FRONTEND_MODULE_ERROR' || /Cannot find module|ChunkLoadError|Loading chunk|Failed to resolve module/.test(message)) {
    return { ...base, category: 'FRONTEND_MODULE_ERROR', systemDefect: true, retryable: false };
  }
  if (code === 'PAGE_UNHEALTHY' || /渲染错误|页面未就绪/.test(message)) return { ...base, category: 'PAGE_UNHEALTHY', retryable: true };
  if (/timed out|timeout|EGO_DEADLINE/i.test(message)) return { ...base, category: 'TIMEOUT', retryable: true };
  if (/navigation|context was destroyed|frame was detached/i.test(message)) return { ...base, category: 'NAVIGATION', retryable: true };
  if (/net::ERR_|ECONN|ENOTFOUND|socket hang up/i.test(message)) return { ...base, category: 'NETWORK', retryable: true };
  // 业务规则拦截（来自业务提示捕获/断言）
  if (/业务规则|业务校验|不允许新增|不允许|请填写|请选择|已存在|无权限/.test(message)) {
    return { ...base, category: 'BUSINESS_RULE', retryable: false };
  }
  if (/\b40[13]\b|login|登录/i.test(message)) return { ...base, category: 'AUTH', retryable: false };
  if (/EGO_TASK_SPACE_USER_IN_CONTROL/.test(String(code)) || /EGO_TASK_SPACE_USER_IN_CONTROL/.test(message)) return { ...base, category: 'HUMAN_CONTROL', retryable: false };
  if (/EGO_|ego-browser|page has been closed/i.test(message)) return { ...base, category: 'ENVIRONMENT', retryable: false };
  return { ...base, category: 'UNKNOWN', retryable: false };
}

async function safe(fn) {
  try {
    return await fn();
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}

/** 会话级证据时间线：console 错误 + 网络失败/慢请求 + 对话框（跨批次由服务端合并） */
function buildTimeline(ctx) {
  const out = { consoleErrors: [], network: [], dialogs: [] };
  try {
    const consoleEvents = ctx.pump?.snapshot('console') ?? [];
    out.consoleErrors = consoleEvents
      .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error')
      .map((e) => ({
        at: e._receivedAt ?? null,
        text: (e.params?.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 500),
      }))
      .slice(-50);
    const networkEvents = ctx.pump?.snapshot('network') ?? [];
    const failed = networkEvents.filter((e) => e.method === 'Network.loadingFailed');
    const responses = networkEvents.filter((e) => e.method === 'Network.responseReceived');
    out.network = [
      ...responses
        .filter((e) => Number(e.params?.response?.status ?? 0) >= 400)
        .map((e) => ({ kind: 'http-error', at: e._receivedAt ?? null, status: e.params.response.status, url: e.params.response.url })),
      ...failed.map((e) => ({ kind: 'failed', at: e._receivedAt ?? null, error: e.params?.errorText ?? null, requestId: e.params?.requestId ?? null })),
    ].slice(-50);
    const dialogEvents = ctx.pump?.snapshot('dialog') ?? [];
    out.dialogs = dialogEvents.map((e) => ({ at: e._receivedAt ?? null, method: e.method })).slice(-20);
  } catch {}
  return out;
}
