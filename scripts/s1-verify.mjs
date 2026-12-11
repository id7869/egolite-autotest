#!/usr/bin/env node
/**
 * S1 真实系统验证（分步，可单独运行）。
 *
 * 步骤：
 *   1 登录 → 2 打开资信开户申请 → 3 新增 → 4 选客户 → 5 表单字段探测 → 6 细单可编辑性 → 7 附件前置检查
 *
 * 设计原则：
 * - 只读优先；不提交单据（送审需人工确认）；
 * - 每步输出结构化结论（passed / failed / blocked / system-defect）；
 * - 凭据从用例 Markdown 的【】参数读取，不落日志。
 *
 * 运行：
 *   node scripts/s1-verify.mjs            # 全部
 *   node scripts/s1-verify.mjs --upto 6   # 只跑到第 6 步
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNlCase } from '../src/parser/nl-case.mjs';
import { runEgoScript } from '../src/ego/session.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASE_FILE = process.env.NL_TEST_CASE ?? 'examples/资信开户/测试用例/资信开户.md';
const CUSTOMER = process.env.NL_TEST_CUSTOMER ?? '示例客户';

const uptoIdx = process.argv.indexOf('--upto');
const UPTO = uptoIdx >= 0 ? Number(process.argv[uptoIdx + 1]) : 7;

function loadCredentials() {
  const parsed = parseNlCase(fs.readFileSync(CASE_FILE, 'utf8'));
  const [enterpriseId, account, password] = parsed.steps[0].params;
  if (!enterpriseId || !account || !password) throw new Error('用例第 1 步缺少【企业id/账号/密码】');
  return { baseUrl: parsed.baseUrl, enterpriseId, account, password };
}

const creds = loadCredentials();
const runDir = fs.mkdtempSync(path.join(process.env.TEMP ?? '/tmp', 'nl-ego-s1v-'));
const inputPath = path.join(runDir, 'input.json');
const outPath = path.join(runDir, 'result.json');
fs.writeFileSync(inputPath, JSON.stringify({ ...creds, customer: CUSTOMER, upto: UPTO }), 'utf8');

const script = `
(async () => {
  const fs = await import('node:fs/promises');
  const input = JSON.parse(await fs.readFile(${JSON.stringify(inputPath)}, 'utf8'));
  const steps = [];
  const step = (id, name, fn) => steps.push({ id, name, fn });
  const t = await taskSpace("s1-verify");
  const p = (await t.pages())[0] ?? t.page("p1");
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  // 注意：该被测系统对带查询参数的 URL 会 ERR_CONNECTION_CLOSED，不能加缓存穿透参数

  // 导航前开启 console 捕获（否则页面加载期前端错误收不到）
  await p.cdp("egoAutomated.disable").catch(() => {});
  await p.cdp("Runtime.enable").catch(() => {});
  const consoleErrors = [];
  const drainConsoleErrors = async () => {
    const events = await p.events().catch(() => []);
    const fresh = events
      .filter((e) => e.method === "Runtime.consoleAPICalled" && e.params?.type === "error")
      .map((e) => (e.params?.args ?? []).map((a) => a.value ?? a.description ?? "").join(" "));
    consoleErrors.push(...fresh);
    return fresh;
  };

  const formValue = (prefix) => p.evaluate((label) => {
    const items = [...document.querySelectorAll('.el-form-item,.elPlus-form-item')];
    return items.find((it) => (it.innerText || '').trim().startsWith(label))?.querySelector('input')?.value ?? null;
  }, prefix);

  step(1, '登录中台', async () => {
    await p.goto(input.baseUrl, { timeout: 30000 });
    await p.waitForTimeout(1500);
    const needLogin = await p.evaluate(() => !!document.querySelector('input[placeholder="请输入账号"]'));
    if (!needLogin) return { skipped: '已登录' };
    await p.fill('loc=css:input[placeholder="请输入企业ID/业务单元ID"]', input.enterpriseId);
    await p.fill('loc=css:input[placeholder="请输入账号"]', input.account);
    await p.fill('loc=css:input[placeholder="请输入密码"]', input.password);
    await p.click('loc=role:button[name="登录"]', { timeout: 5000 });
    await p.waitForTimeout(4000);
    if (!(await p.url()).includes('/wel/index')) throw new Error('登录后未进入首页：' + (await p.url()));
    return { url: await p.url() };
  });

  step(2, '打开资信开户申请', async () => {
    await p.fill('loc=css:input[placeholder="菜单名称/拼音/编码/首字母"]', '资信开户申请');
    await p.waitForTimeout(1500);
    // 菜单结果是 el-autocomplete 的 li[role=option]，须点 .name 精确匹配（排除「(批量)」）
    const clicked = await p.evaluate(() => {
      const opts = [...document.querySelectorAll('li[role="option"]')];
      const target = opts.find((li) => (li.querySelector('.name')?.textContent?.trim() || '') === '资信开户申请');
      if (!target) return false;
      target.click();
      return true;
    });
    if (!clicked) throw new Error('菜单搜索结果中没有「资信开户申请」');

    // 等待健康：目标路由 + 工具栏「新增」+ 无前端模块错误
    let healthy = false;
    let lastState = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await p.waitForTimeout(6000);
      lastState = await p.evaluate(() => {
        const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        return {
          onRoute: location.href.includes('firstCreditOpenApply'),
          addButtons: [...document.querySelectorAll('button')].filter((b) => (b.innerText || '').trim() === '新增' && visible(b)).length,
        };
      });
      if (lastState.onRoute && lastState.addButtons > 0) { healthy = true; break; }
      // 重新点菜单（tab 已存在时会激活）
      await p.evaluate(() => {
        const opts = [...document.querySelectorAll('li[role="option"]')];
        opts.find((li) => (li.querySelector('.name')?.textContent?.trim() || '') === '资信开户申请')?.click();
      });
    }

    if (!healthy) {
      // 抓前端错误作为根因证据
      await drainConsoleErrors();
      const frontend = consoleErrors.filter((e) => /Cannot find module|ChunkLoadError|Failed to resolve/.test(String(e)));
      const detail = frontend.length ? '；前端错误：' + frontend[frontend.length - 1].slice(0, 200) : '';
      const e = new Error('微应用未渲染出工具栏：' + JSON.stringify(lastState) + detail);
      e.code = frontend.length ? 'FRONTEND_MODULE_ERROR' : 'PAGE_UNHEALTHY';
      throw e;
    }
    return { url: await p.url(), addButtons: lastState.addButtons };
  });

  step(3, '点击新增', async () => {
    // 工具栏可能随微应用异步渲染：等按钮出现再点
    let found = false;
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      found = await p.evaluate(() => {
        const b = [...document.querySelectorAll('button')].filter((x) => (x.innerText || '').trim() === '新增' && x.getBoundingClientRect().width > 0);
        if (!b.length) return false;
        b[0].click();
        return true;
      });
      if (found) break;
      await p.waitForTimeout(800);
    }
    if (!found) throw new Error('未找到主表「新增」');
    await p.waitForTimeout(2000);
    // 等表单出现
    let formReady = false;
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      formReady = await p.evaluate(() =>
        [...document.querySelectorAll('.el-form-item,.elPlus-form-item')].some((it) => (it.innerText || '').trim().startsWith('客户名称')),
      );
      if (formReady) break;
      await p.waitForTimeout(600);
    }
    if (!formReady) throw new Error('新增后未进入表单');
    return { formVisible: true };
  });

  step(4, '选择客户', async () => {
    await p.evaluate(() => {
      const items = [...document.querySelectorAll('.el-form-item,.elPlus-form-item')];
      items.find((it) => (it.innerText || '').trim().startsWith('客户名称'))?.querySelector('button.elPlus-button')?.click();
    });
    // 等弹框内的客户名称输入框出现
    let ready = false;
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      ready = await p.evaluate(() => {
        const input = [...document.querySelectorAll('input')].find((i) => i.placeholder === '请输入客户名称' && i.getBoundingClientRect().width > 0);
        return !!input;
      });
      if (ready) break;
      await p.waitForTimeout(600);
    }
    if (!ready) throw new Error('客户选择弹框未打开');
    await p.fill('loc=css:input[placeholder="请输入客户名称"]', input.customer);
    await p.click('loc=role:button[name="查询"]', { timeout: 5000 });
    await p.waitForTimeout(3000);
    const iconPos = await p.evaluate((name) => {
      const modal = [...document.querySelectorAll('.vxe-modal--wrapper')].find((m) => { const r = m.getBoundingClientRect(); return r.width > 0 && (m.innerText || '').includes('客户选择'); });
      const tr = [...modal.querySelectorAll('tr.vxe-body--row')].find((x) => (x.innerText || '').includes(name));
      if (!tr) return null;
      const rid = tr.getAttribute('rowid');
      for (const c of [...modal.querySelectorAll('tr[rowid="' + rid + '"]')]) {
        const i = c.querySelector('.vxe-radio--icon');
        if (i && i.getBoundingClientRect().width > 0) { const r = i.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; }
      }
      return null;
    }, input.customer);
    if (!iconPos) throw new Error('客户无结果：' + input.customer);
    await p.mouse.click(iconPos.x, iconPos.y, { label: '选择客户' });
    await p.waitForTimeout(800);
    const okPos = await p.evaluate(() => {
      const modal = [...document.querySelectorAll('.vxe-modal--wrapper')].find((m) => { const r = m.getBoundingClientRect(); return r.width > 0 && (m.innerText || '').includes('客户选择'); });
      const b = [...modal.querySelectorAll('button')].find((x) => (x.innerText || '').replace(/\\s/g, '') === '确定');
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    });
    await p.mouse.click(okPos.x, okPos.y, { label: '确认客户' });
    await p.waitForTimeout(3000);
    const msgs = await p.evaluate(() => [...document.querySelectorAll('[class*="message"],[role="alert"]')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0; }).map((el) => (el.innerText || '').trim()).filter(Boolean));
    if (msgs.length) {
      const e = new Error('业务拦截：' + msgs[0]);
      e.code = 'BUSINESS_RULE';
      throw e;
    }
    const name = await formValue('客户名称');
    if (!name) throw new Error('客户未回填');
    return { customerName: name, customerCode: await formValue('客户编码') };
  });

  step(5, '探测总单额度字段', async () => {
    const fields = await p.evaluate(() => [...document.querySelectorAll('.el-form-item,.elPlus-form-item')].map((it) => {
      const label = (it.querySelector('.form-item__title, label, [class*="title"]')?.innerText || '').replace(/\\s+/g, ' ').trim();
      return label ? { label: label.slice(0, 20), value: it.querySelector('input')?.value ?? null } : null;
    }).filter(Boolean));
    const wanted = ['总正式额度', '总正式天数'];
    const missing = wanted.filter((w) => !fields.some((f) => f.label.includes(w)));
    return { fields: fields.map((f) => f.label), missing, verdict: missing.length ? 'FIELD_MISSING' : 'OK' };
  });

  step(6, '探测细单可编辑性', async () => {
    const detail = await p.evaluate(() => {
      const rows = [...document.querySelectorAll('tr.vxe-body--row')];
      const target = rows.find((tr) => (tr.innerText || '').includes('缺省账户'));
      const editBtns = [...document.querySelectorAll('button')].filter((b) => (b.innerText || '').trim() === '编辑');
      return {
        rowFound: !!target,
        rowText: target ? (target.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60) : null,
        rowInputs: target ? target.querySelectorAll('input').length : 0,
        checkboxDisabled: target ? [...target.querySelectorAll('.vxe-cell--checkbox')].some((c) => c.className.includes('is--disabled')) : null,
        editDisabled: editBtns.map((b) => b.disabled || b.getAttribute('aria-disabled') === 'true'),
      };
    });
    return { ...detail, verdict: detail.rowInputs === 0 ? 'READ_ONLY' : 'EDITABLE' };
  });

  step(7, '附件前置检查（已知系统缺陷）', async () => {
    // 放弃当前新增，回到表格，查询是否存在可右键的总单
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '放弃' && x.getBoundingClientRect().width > 0);
      b?.click();
    });
    await p.waitForTimeout(2000);
    // 若有确认框，确认放弃
    const hasConfirm = await p.evaluate(() => [...document.querySelectorAll('button')].some((b) => /确\\s*定|确\\s*认/.test(b.innerText || '') && b.getBoundingClientRect().width > 0));
    if (hasConfirm) {
      await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /确\\s*定|确\\s*认/.test(x.innerText || '') && x.getBoundingClientRect().width > 0); b?.click(); });
      await p.waitForTimeout(2000);
    }
    const qPos = await p.evaluate(() => { const el = document.querySelector('.search-button'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
    if (qPos) { await p.mouse.click(qPos.x, qPos.y, { label: '查询' }); await p.waitForTimeout(5000); }
    const rows = await p.evaluate(() => {
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      return [...document.querySelectorAll('.vxe-body--row')].filter(visible).map((tr) => ({ rowid: tr.getAttribute('rowid'), text: (tr.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80) }));
    });
    return {
      savedOrders: rows.length,
      canOpenAttachment: rows.length > 0,
      // 已知系统缺陷：附件窗口缺「其他附件」（用户确认）
      knownDefect: 'ATTACHMENT_OTHER_MISSING',
      verdict: rows.length > 0 ? 'CAN_PROCEED' : 'BLOCKED_NO_SAVED_ORDER',
    };
  });

  const results = [];
  // 级联依赖：前面的关键步骤未通过时，后续步骤无法执行，标为 blocked（而非失败）
  let blockedBy = null;
  for (const s of steps) {
    if (s.id > input.upto) { results.push({ id: s.id, name: s.name, status: 'skipped' }); continue; }
    if (blockedBy !== null) {
      results.push({ id: s.id, name: s.name, status: 'blocked', blockedBy, note: '前置步骤未通过，级联跳过' });
      continue;
    }
    const t0 = Date.now();
    try {
      const data = await s.fn();
      const status = data?.verdict === 'FIELD_MISSING' ? 'system-defect' : data?.verdict === 'BLOCKED_NO_SAVED_ORDER' ? 'blocked' : 'passed';
      results.push({ id: s.id, name: s.name, status, durationMs: Date.now() - t0, data });
      // 第 2 步（打开页面）是后续所有步骤的前置；未通过则级联阻塞
      if (s.id === 2 && status !== 'passed') blockedBy = 2;
    } catch (error) {
      const code = error?.error_code || error?.code;
      // 前端模块/构建错误 = 系统缺陷，不是用例或框架失败
      const isSystemDefect = code === 'FRONTEND_MODULE_ERROR';
      results.push({
        id: s.id, name: s.name,
        status: isSystemDefect ? 'system-defect' : 'failed',
        durationMs: Date.now() - t0,
        error: { code, message: String(error?.message || error) },
        knownDefect: isSystemDefect ? 'FRONTEND_MODULE_MISSING' : undefined,
      });
      if (s.id === 2) blockedBy = 2;
    }
  }

  await fs.writeFile(${JSON.stringify(outPath)}, JSON.stringify({ results }, null, 2), 'utf8');
  await t.finish({ keep: [] }).catch(() => undefined);
})();
`;

const run = await runEgoScript(script, { timeoutMs: 300_000 });
let out = null;
try {
  out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
} catch {
  out = null;
}
fs.rmSync(runDir, { recursive: true, force: true });

if (!out) {
  console.error('未产出结果文件');
  console.error(run.stderr.slice(-3000));
  process.exit(1);
}

const STATUS_LABEL = { passed: '✔ 通过', failed: '✖ 失败', blocked: '⏸ 阻塞', 'system-defect': '⚠ 系统缺陷', skipped: '— 跳过' };
for (const r of out.results) {
  console.log(`${STATUS_LABEL[r.status] ?? r.status}  第${r.id}步 ${r.name}`);
  if (r.blockedBy) console.log(`        级联阻塞：第 ${r.blockedBy} 步未通过`);
  if (r.error) console.log(`        [${r.error.code ?? 'ERROR'}] ${r.error.message.slice(0, 200)}`);
  if (r.data?.missing?.length) console.log(`        缺失字段：${r.data.missing.join(', ')}`);
  if (r.data?.verdict) console.log(`        结论：${r.data.verdict}`);
  if (r.knownDefect) console.log(`        已知缺陷：${r.knownDefect}`);
  else if (r.data?.knownDefect) console.log(`        已知缺陷：${r.data.knownDefect}`);
}
const failed = out.results.filter((r) => r.status === 'failed').length;
console.log(`\n${out.results.length} 步：通过 ${out.results.filter((r) => r.status === 'passed').length} / 系统缺陷 ${out.results.filter((r) => r.status === 'system-defect').length} / 阻塞 ${out.results.filter((r) => r.status === 'blocked').length} / 失败 ${failed}`);
if (failed > 0) process.exitCode = 1;
