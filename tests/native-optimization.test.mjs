import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  SECRET_PATTERN,
  collectSecrets,
  collectSecretNames,
  applySecrets,
  redactSecrets,
} from '../src/core/secrets.mjs';
import { ACTIONS, ACTION_NAMES } from '../src/core/actions.mjs';
import { ASSERTIONS, ASSERTION_KINDS } from '../src/core/assertions.mjs';
import { validateStep, validateSteps, isValidTarget } from '../src/core/step-ir.mjs';
import { buildExecutorInput } from '../src/ego/execute.mjs';
import { summarizeSession } from '../src/core/report.mjs';
import { SessionManager } from '../src/server/sessions.mjs';

/* ------------------------------ secrets ------------------------------ */

test('secret：收集与替换', () => {
  const step = { value: '{{secret:DB_PASS}}', target: { by: 'label', text: '密码' } };
  assert.deepEqual(collectSecretNames(step), ['DB_PASS']);
  const { value, missing } = applySecrets(step, { DB_PASS: 'p@ss' });
  assert.equal(value.value, 'p@ss');
  assert.deepEqual(missing, []);
});

test('secret：缺失密钥保留原样并记录', () => {
  const { value, missing } = applySecrets({ v: '{{ secret:NOPE }}' }, {});
  assert.equal(value.v, '{{ secret:NOPE }}');
  assert.deepEqual(missing, ['NOPE']);
});

test('secret：显式 > 环境变量 > 文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-secrets-'));
  const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(file, JSON.stringify({ A: 'file-a', B: 'file-b', C: 'file-c' }), 'utf8');
  const merged = collectSecrets({ C: 'explicit-c' }, { file, env: { NL_EGO_SECRET_B: 'env-b' } });
  assert.equal(merged.A, 'file-a');
  assert.equal(merged.B, 'env-b');
  assert.equal(merged.C, 'explicit-c');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('secret：脱敏回填为 {{secret:NAME}}', () => {
  const redacted = redactSecrets({ a: 'login p@ssword done', b: { c: 'p@ssword' } }, { DB_PASS: 'p@ssword' });
  assert.equal(redacted.a, 'login {{secret:DB_PASS}} done');
  assert.equal(redacted.b.c, '{{secret:DB_PASS}}');
});

test('secret：短值也必须脱敏（不得因长度被跳过）', () => {
  const redacted = redactSecrets({ a: 'abc' }, { S: 'abc' });
  assert.equal(redacted.a, '{{secret:S}}');
});

test('secret：目录脱敏（证据文件/文本文件）', async () => {
  const { redactDirectory } = await import('../src/core/secrets.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-secret-dir-'));
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'interactive-x.json'), JSON.stringify({ value: 'Sup3rSecret!' }), 'utf8');
  fs.writeFileSync(path.join(dir, 'sub', 'console.txt'), 'pw=Sup3rSecret!', 'utf8');
  fs.writeFileSync(path.join(dir, 'shot.png'), 'Sup3rSecret!', 'utf8'); // 二进制不处理
  redactDirectory(dir, { PW: 'Sup3rSecret!' });
  assert.equal(fs.readFileSync(path.join(dir, 'interactive-x.json'), 'utf8').includes('Sup3rSecret!'), false);
  assert.equal(fs.readFileSync(path.join(dir, 'sub', 'console.txt'), 'utf8'), 'pw={{secret:PW}}');
  assert.equal(fs.readFileSync(path.join(dir, 'shot.png'), 'utf8'), 'Sup3rSecret!');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('secret：保留证据断言 evidence（classifyError 不丢弃）', async () => {
  const { classifyError } = await import('../src/ego/runtime/executor.mjs');
  const err = Object.assign(new Error('断言失败 [businessMessage]'), {
    code: 'ASSERTION_MISMATCH',
    evidence: { network: '500 /api/x' },
    expected: 'a',
    actual: 'b',
  });
  const classified = classifyError(err);
  assert.equal(classified.category, 'ASSERTION_MISMATCH');
  assert.deepEqual(classified.evidence, { network: '500 /api/x' });
  assert.equal(classified.expected, 'a');
});

test('buildExecutorInput：未解析的密钥报 UNRESOLVED_SECRET', () => {
  assert.throws(
    () => buildExecutorInput([{ id: 's1', action: 'fill', target: { by: 'label', text: 'x' }, value: '{{secret:MISSING}}' }], { secrets: {} }),
    (e) => e.code === 'UNRESOLVED_SECRET',
  );
});

test('buildExecutorInput：执行期临时含密钥值（产物落盘前必须脱敏）', () => {
  const input = buildExecutorInput(
    [{ id: 's1', action: 'fill', target: { by: 'label', text: '密码' }, value: '{{secret:PW}}' }],
    { secrets: { PW: 'topsecret' } },
  );
  assert.equal(input.steps[0].value, 'topsecret');
  assert.deepEqual(input.secretNames, ['PW']);
  assert.equal(JSON.stringify(input).includes('topsecret'), true, '值会进入 steps（执行必需）');
});

/* ------------------------------ 契约增量 ------------------------------ */

test('动作：新增 tabs/adopt/release/fetch/info', () => {
  for (const name of ['tabs', 'adopt', 'release', 'fetch', 'info']) {
    assert.ok(ACTION_NAMES.includes(name), `缺少动作 ${name}`);
    assert.ok(ACTIONS[name].group, `${name} 缺少 group`);
    assert.ok(ACTIONS[name].ego, `${name} 缺少 ego 承载`);
  }
  assert.ok(ACTION_NAMES.length >= 85);
});

test('断言：新增 tableCell/rowByKey/tabActive/businessErrorEvidence', () => {
  for (const kind of ['tableCell', 'rowByKey', 'tabActive', 'businessErrorEvidence']) {
    assert.ok(ASSERTION_KINDS.includes(kind), `缺少断言 ${kind}`);
    assert.ok(ASSERTIONS[kind].compare);
  }
  assert.ok(ASSERTION_KINDS.length >= 34);
});

test('StepIR：ref 定位合法', () => {
  assert.equal(isValidTarget({ ref: '@21' }), true);
  assert.equal(isValidTarget({ by: 'role', role: 'button', name: 'x', nth: 0 }), true);
  assert.equal(validateStep({ id: 's1', action: 'click', target: { ref: '@21' } }).ok, true);
});

test('StepIR：tableCell 需要 column，rowByKey 需要 rowKey', () => {
  const a = validateStep({ id: 's1', action: 'assert', target: { by: 'css', selector: 'table' }, assert: { kind: 'tableCell', expected: 'x' } });
  assert.equal(a.ok, false);
  assert.ok(a.issues.some((i) => i.code === 'ASSERT_FIELD_REQUIRED'));
  const b = validateStep({ id: 's2', action: 'assert', target: { by: 'css', selector: 'table' }, assert: { kind: 'rowByKey', expected: 'x' } });
  assert.equal(b.ok, false);
  const ok = validateStep({ id: 's3', action: 'assert', target: { by: 'css', selector: 'table' }, assert: { kind: 'tableCell', column: '额度', rowKey: { 客户: 'A' }, expected: '1' } });
  assert.equal(ok.ok, true);
});

test('StepIR：dependsOn 与 expectation 校验', () => {
  assert.equal(validateStep({ id: 's1', action: 'reload', dependsOn: ['s0'] }).ok, true);
  assert.equal(validateStep({ id: 's2', action: 'reload', dependsOn: 's0' }).ok, false);
  // expectation 只对 assert 步骤生效
  assert.equal(validateStep({ id: 's3', action: 'reload', expectation: 0 }).ok, false);
  assert.equal(validateStep({
    id: 's3b', action: 'assert', target: { by: 'css', selector: 'td' },
    assert: { kind: 'text', expected: 'x' }, expectation: 0,
  }).ok, true);
  assert.equal(validateStep({ id: 's4', action: 'reload', expectation: {} }).ok, false);
});

test('会话：整批 blocked 不得报 passed（执行器失败标志 + 报告）', async () => {
  const root = tmpRoot();
  const runner = async (steps, opts = {}) => {
    const results = (steps ?? []).map((s) => ({ id: s.id, action: s.action, status: 'blocked', blockedBy: 'x', durationMs: 0 }));
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: results, failed: true, blockedCount: results.length } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'b1', action: 'reload', dependsOn: ['typo'] }]);
  const done = await mgr.finishSession(s.id);
  const report = JSON.parse(fs.readFileSync(path.join(done.reportPath.replace(/report\.html$/, 'report.json')), 'utf8'));
  assert.equal(report.status, 'failed');
  assert.equal(report.stats.blocked, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：自动 activePage 失败不丢用户步骤（soft 合成步骤 + 不入 steps）', async () => {
  const root = tmpRoot();
  const runner = fakeRunner((call, steps, opts) => {
    // 模拟自动 switchPage 失败：返回 failed 结果，但用户步骤仍执行
    const results = (steps ?? []).map((s) => (s.id === '__auto_switch__'
      ? { id: s.id, action: s.action, status: 'failed', error: { category: 'LOCATOR_NOT_FOUND', message: 'no page' }, durationMs: 0 }
      : { id: s.id, action: s.action, status: 'passed', durationMs: 1 }));
    return { steps: results, failed: true };
  });
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'n1', action: 'newPage', label: 'tmp' }]);
  await mgr.addSteps(s.id, [{ id: 'u1', action: 'reload' }, { id: 'u2', action: 'reload' }]);
  const view = mgr.view(mgr.get(s.id));
  assert.ok(view.steps.some((x) => x.id === 'u1') && view.steps.some((x) => x.id === 'u2'), '用户步骤不得被丢弃');
  assert.ok(!view.steps.some((x) => x.id === '__auto_switch__'), '合成步骤不进 steps');
  assert.equal(view.autoSwitch.status, 'failed');
  assert.equal(view.activePage, null, '自动切换失败应清空陈旧 activePage');
  fs.rmSync(root, { recursive: true, force: true });
});

test('secret：脱敏不可重入污染（短值/子串）', async () => {
  const { redactSecrets } = await import('../src/core/secrets.mjs');
  const out = redactSecrets('pw=abcdef note=secret', { A: 'abcdef', B: 'secret' });
  assert.equal(out, 'pw={{secret:A}} note={{secret:B}}');
  // JSON 结构化脱敏不破坏数字
  const { redactFile } = await import('../src/core/secrets.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-secret-json-'));
  const file = path.join(dir, 'r.json');
  fs.writeFileSync(file, JSON.stringify({ n: 1, s: 'v1' }), 'utf8');
  redactFile(file, { ONE: '1' });
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.n, 1, '数字不应被改成字符串标记');
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------ 会话能力 ------------------------------ */

function fakeRunner(behavior) {
  const calls = [];
  const fn = async (steps, opts = {}) => {
    calls.push({ steps, opts });
    const outcome = behavior(calls.length, steps, opts) ?? {};
    const results = outcome.steps ?? (steps ?? []).map((s) => ({
      id: s.id,
      action: s.action,
      status: outcome.failed ? 'failed' : (s.blocked ? 'blocked' : 'passed'),
      durationMs: 1,
      ...(outcome.failed ? { error: { category: 'TIMEOUT', message: 'boom' } } : {}),
    }));
    return {
      data: {
        spaceId: 7,
        spaceName: opts.spaceName,
        page: outcome.page ?? 'p1',
        url: 'http://x/',
        title: 'T',
        ...(outcome.pageAliases ? { pageAliases: outcome.pageAliases } : {}),
        steps: results,
        failed: Boolean(outcome.failed),
      },
    };
  };
  fn.calls = calls;
  return fn;
}

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nl-session-'));
}

test('会话：activePage 自动附着（首步非页面切换时插入 switchPage）', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'p1', action: 'newPage', label: 'credit' }]);
  await mgr.addSteps(s.id, [{ id: 'a', action: 'fill', target: { by: 'css', selector: 'x' }, value: 'v' }]);
  const last = runner.calls[runner.calls.length - 1];
  assert.equal(last.steps[0].action, 'switchPage');
  assert.equal(last.steps[0].label, 'credit');
  assert.equal(last.steps[0].auto, true);
  // 自动插入的步骤不进入 submittedSteps（录制/固化只含用户提交的步骤）
  assert.ok(!mgr.get(s.id).submittedSteps.some((x) => x.id === '__auto_switch__'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：恢复后可续跑（未 finish 的落盘会话 status=created）', async () => {
  const root = tmpRoot();
  const first = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = first.create({});
  await first.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  const second = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const recovered = second.get(s.id);
  assert.equal(recovered.status, 'created');
  assert.equal(recovered.recovered, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：resume 重附着并保持历史', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  const view = await mgr.resume(s.id);
  assert.equal(view.status, 'created');
  assert.ok(view.steps.length >= 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：takeover 传入 takeover 选项', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  await mgr.takeover(s.id);
  const call = runner.calls[runner.calls.length - 1];
  assert.equal(call.opts.takeover, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：finish(keep) 后 resume 走 claim 并可续跑', async () => {
  const root = tmpRoot();
  const calls = [];
  const runner = async (steps, opts = {}) => {
    calls.push({ steps, opts });
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'passed', durationMs: 1 })), failed: false } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  await mgr.setKeepPages(s.id, ['p1']);
  await mgr.finishSession(s.id);
  const view = await mgr.resume(s.id);
  assert.equal(view.status, 'created');
  const resumeCall = calls[calls.length - 1];
  assert.equal(resumeCall.opts.resume, true);
  assert.equal(resumeCall.opts.claim, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：keepPages 透传到 finish', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  mgr.setKeepPages(s.id, ['p2']);
  await mgr.finishSession(s.id);
  const call = runner.calls[runner.calls.length - 1];
  assert.deepEqual(call.opts.keepPages, ['p2']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：expectation 追踪（verified）', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({ expectations: [{ text: '审批状态=审批通过' }] });
  await mgr.addSteps(s.id, [
    { id: 'a1', action: 'assert', target: { by: 'css', selector: 'td' }, assert: { kind: 'text', expected: '审批通过' }, expectation: 0 },
  ]);
  const view = mgr.view(mgr.get(s.id));
  assert.equal(view.expectations[0].status, 'verified');
  fs.rmSync(root, { recursive: true, force: true });
});

/* ------------------------------ 报告汇总 ------------------------------ */

test('报告：summarizeSession 聚合阻塞/缺陷/预期覆盖率', () => {
  const result = {
    expectations: [{ text: 'e1', status: 'verified' }, { text: 'e2', status: 'unverified' }],
    results: [{
      rows: [{
        steps: [
          { id: 's1', action: 'click', status: 'failed', error: { category: 'FRONTEND_MODULE_ERROR', message: 'Cannot find module', systemDefect: true } },
          { id: 's2', action: 'click', status: 'blocked', blockedBy: 's1' },
          { id: 's3', action: 'assert', status: 'passed' },
        ],
      }],
    }],
  };
  const summary = summarizeSession(result);
  assert.equal(summary.defects.length, 1);
  assert.equal(summary.defects[0].category, 'FRONTEND_MODULE_ERROR');
  assert.deepEqual(summary.blocked.map((b) => b.id), ['s2']);
  assert.deepEqual(summary.coverage, { total: 2, verified: 1, failed: 0, unverified: 1, blocked: 0 });
});

/* ------------------------------ 定位 v2 ------------------------------ */

test('定位：nameContains → 原生 name* 子串选择器（无需页面）', async () => {
  const { resolveTarget } = await import('../src/ego/runtime/locator.mjs');
  const r = await resolveTarget(null, { by: 'role', role: 'button', name: '新增', nameContains: true });
  assert.equal(r.selector, 'loc=role:button[name*="新增"]');
  const r2 = await resolveTarget(null, { by: 'role', role: 'button', name: '新增' });
  assert.equal(r2.selector, 'loc=role:button[name="新增"]');
});

test('定位：css + nth 走 mark 通道（含 nth 标记）', async () => {
  const { resolveTarget } = await import('../src/ego/runtime/locator.mjs');
  const calls = [];
  const fakePage = {
    evaluate: async (_fn, arg) => {
      calls.push(arg);
      return { ok: true };
    },
  };
  const r = await resolveTarget(fakePage, { by: 'css', selector: '.btn', nth: 1 });
  assert.match(r.selector, /^loc=css:\[data-nltest="/);
  assert.equal(calls[0].candidate.nth, 1);
  assert.equal(calls[0].candidate.selector, '.btn');
});

test('定位：ref 可用于动作；断言 resolveCss 明确拒绝', async () => {
  const { resolveTarget, resolveCss } = await import('../src/ego/runtime/locator.mjs');
  const r = await resolveTarget(null, { ref: '@21' });
  assert.equal(r.selector, '@21');
  assert.equal(r.kind, 'ref');
  await assert.rejects(
    () => resolveCss(null, { ref: '@21' }),
    (e) => e.code === 'LOCATOR_UNSUPPORTED' && /ref/.test(e.message),
  );
});

test('定位：frame 字段限定作用域（展开为 frame 候选）', async () => {
  const { resolveTarget } = await import('../src/ego/runtime/locator.mjs');
  const seen = [];
  const fakePage = {
    evaluate: async (_fn, arg) => {
      seen.push(arg.candidate);
      return { ok: true, scope: 'frame-child' };
    },
  };
  const r = await resolveTarget(fakePage, { by: 'css', selector: '.btn', frame: { name: 'main' } });
  assert.equal(seen[0].by, 'frame');
  assert.equal(seen[0].name, 'main');
  assert.equal(seen[0].then.selector, '.btn');
  assert.equal(r.kind, 'frame');
});

test('StepIR：assert 步骤也校验 expectation/dependsOn；target 新字段类型校验', () => {
  const badExp = validateStep({
    id: 's1', action: 'assert', target: { by: 'css', selector: 'td' },
    assert: { kind: 'text', expected: 'x' }, expectation: {},
  });
  assert.equal(badExp.ok, false);
  const badNth = validateStep({ id: 's2', action: 'click', target: { by: 'css', selector: '.x', nth: '1' } });
  assert.equal(badNth.ok, false);
  const badFrame = validateStep({ id: 's3', action: 'click', target: { by: 'css', selector: '.x', frame: 'main' } });
  assert.equal(badFrame.ok, false);
  const badRowKey = validateStep({
    id: 's4', action: 'assert', target: { by: 'css', selector: 'table' },
    assert: { kind: 'rowByKey', rowKey: null, expected: 'x' },
  });
  assert.equal(badRowKey.ok, false);
  const badScope = validateStep({ id: 's5', action: 'snapshot', scope: 'viewport' });
  assert.equal(badScope.ok, false);
  const okScope = validateStep({ id: 's6', action: 'snapshot', scope: 'full_page' });
  assert.equal(okScope.ok, true);
});

/* ------------------------------ activePage 状态机 ------------------------------ */

test('会话：activePage 在 closePage 后清空（不残留陈旧别名）', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [
    { id: 'a', action: 'newPage', label: 'tmp' },
    { id: 'b', action: 'closePage', label: 'tmp' },
  ]);
  assert.equal(mgr.view(mgr.get(s.id)).activePage, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：activePage 采用执行器回报的当前页别名（switchPage url）', async () => {
  const root = tmpRoot();
  const runner = fakeRunner(() => ({
    page: 'p2',
    pageAliases: { bpm: 'p2' },
  }));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'switchPage', url: 'bpm' }]);
  assert.equal(mgr.view(mgr.get(s.id)).activePage, 'bpm');
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：resume/takeover 失败时抛错且不伪装成功', async () => {
  const root = tmpRoot();
  const runner = async () => { throw Object.assign(new Error('TaskSpace 不存在'), { code: 'EGO_SPACE_NOT_FOUND' }); };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await assert.rejects(() => mgr.resume(s.id), /TaskSpace 不存在/);
  const view = mgr.view(mgr.get(s.id));
  assert.equal(view.status, 'error');
  assert.equal(view.error.code, 'EGO_SPACE_NOT_FOUND');
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：HTTP 创建会话（casePath）也能加载预期结果', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  const caseFile = path.join(root, '测试用例', 'demo.md');
  fs.writeFileSync(caseFile, `# 测试用例模板\n\n- 用例名称：demo\n- 被测地址：https://x.test/\n\n## 操作步骤\n\n1. 打开系统\n\n## 预期结果\n\n- 界面显示成功\n`, 'utf8');
  const { createFrameworkServer } = await import('../src/server/http.mjs');
  const { SessionManager } = await import('../src/server/sessions.mjs');
  const runner = fakeRunner(() => ({}));
  const sessions = new SessionManager({ runner, runsRoot: path.join(root, 'runs') });
  const fw = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), runner, port: 0 });
  await new Promise((resolve) => fw.server.listen(0, '127.0.0.1', resolve));
  const port = fw.server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ casePath: '测试用例/demo.md' }),
    });
    const body = await res.json();
    assert.equal(res.status, 201);
    assert.equal(body.expectations.length, 1);
    assert.equal(body.expectations[0].text, '界面显示成功');
  } finally {
    await new Promise((resolve) => fw.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('StepIR：validateSteps 校验依赖引用（同批/knownIds/自引用/未知）', () => {
  assert.equal(validateSteps([{ id: 'a', action: 'reload' }, { id: 'b', action: 'reload', dependsOn: ['a'] }]).ok, true);
  assert.equal(validateSteps([{ id: 'b', action: 'reload', dependsOn: ['x'] }]).ok, false);
  assert.equal(validateSteps([{ id: 'b', action: 'reload', dependsOn: ['x'] }], { knownIds: ['x'] }).ok, true);
  assert.equal(validateSteps([{ id: 'a', action: 'reload', dependsOn: ['a'] }]).ok, false);
});

test('会话：autoSwitch 降级历史跨成功批次保留并进报告', async () => {
  const root = tmpRoot();
  let call = 0;
  const runner = async (steps, opts = {}) => {
    call += 1;
    const results = (steps ?? []).map((s) => (s.id === '__auto_switch__' && call === 2
      ? { id: s.id, action: s.action, status: 'failed', error: { category: 'LOCATOR_NOT_FOUND', message: 'ghost' }, durationMs: 0 }
      : { id: s.id, action: s.action, status: 'passed', durationMs: 1 }));
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: results, failed: results.some((r) => r.status === 'failed') } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'n1', action: 'newPage', label: 'tmp' }]);
  await mgr.addSteps(s.id, [{ id: 'u1', action: 'reload' }]);
  await mgr.addSteps(s.id, [{ id: 'u2', action: 'reload' }]);
  const view = mgr.view(mgr.get(s.id));
  assert.equal(view.autoSwitchHistory.length, 1, '降级历史不能被后续成功批次抹掉');
  const done = await mgr.finishSession(s.id);
  const report = JSON.parse(fs.readFileSync(done.reportPath.replace(/report\.html$/, 'report.json'), 'utf8'));
  assert.equal(report.sessionSummary.autoSwitchHistory.length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：历史批次错误在成功批次后清除，报告不假阴性', async () => {
  const root = tmpRoot();
  let call = 0;
  const runner = async (steps, opts = {}) => {
    call += 1;
    if (call === 1) throw new Error('临时错误');
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'passed', durationMs: 1 })), failed: false } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await assert.rejects(() => mgr.addSteps(s.id, [{ id: 'e1', action: 'reload' }]));
  await mgr.addSteps(s.id, [{ id: 'e2', action: 'reload' }]);
  assert.equal(mgr.view(mgr.get(s.id)).error, null);
  const done = await mgr.finishSession(s.id);
  const report = JSON.parse(fs.readFileSync(done.reportPath.replace(/report\.html$/, 'report.json'), 'utf8'));
  assert.equal(report.status, 'passed');
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：soft-failed 默认判 failed，strictSoft:false 才放宽', async () => {
  const root = tmpRoot();
  const runner = async (steps, opts = {}) => ({
    data: {
      spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't',
      steps: (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'soft-failed', durationMs: 1 })),
      failed: false, softFailures: (steps ?? []).map((x) => x.id),
    },
  });
  for (const [strictSoft, expectStatus, expectSoft] of [[undefined, 'failed', 1], [false, 'passed', 1]]) {
    const dir = path.join(root, String(strictSoft));
    const mgr = new SessionManager({ runner, runsRoot: dir });
    const s = mgr.create({ options: strictSoft === false ? { strictSoft: false } : {} });
    await mgr.addSteps(s.id, [{ id: 's1', action: 'assert', target: { by: 'css', selector: 'td' }, assert: { kind: 'text', expected: 'x' }, soft: true }]);
    const done = await mgr.finishSession(s.id);
    const report = JSON.parse(fs.readFileSync(done.reportPath.replace(/report\.html$/, 'report.json'), 'utf8'));
    assert.equal(report.status, expectStatus);
    assert.equal(report.stats.softFailed, expectSoft);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：finish 期间取消 → 终态保持 cancelled', async () => {
  const root = tmpRoot();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const runner = async (steps, opts = {}) => {
    if (opts.finish) await gate;
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: [], failed: false } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  const finishing = mgr.finishSession(s.id);
  await new Promise((r) => setTimeout(r, 20));
  await mgr.cancel(s.id);
  release();
  const result = await finishing;
  assert.equal(result.status, 'cancelled');
  fs.rmSync(root, { recursive: true, force: true });
});

test('HTTP：chunked 写请求缺少 JSON Content-Type 返回 415', async () => {
  const root = tmpRoot();
  const { createFrameworkServer } = await import('../src/server/http.mjs');
  const fw = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), runner: fakeRunner(() => ({})), port: 0 });
  await new Promise((resolve) => fw.server.listen(0, '127.0.0.1', resolve));
  const port = fw.server.address().port;
  try {
    const res = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/sessions', method: 'POST', headers: { 'transfer-encoding': 'chunked' } }, (r) => {
        r.resume();
        resolve(r.statusCode);
      });
      req.on('error', reject);
      req.write('{}');
      req.end();
    });
    assert.equal(res, 415);
  } finally {
    await new Promise((resolve) => fw.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP：casePath 越界返回 403', async () => {
  const root = tmpRoot();
  const outside = path.join(os.tmpdir(), `nl-outside-${Date.now()}.md`);
  fs.writeFileSync(outside, '# x\n', 'utf8');
  const { createFrameworkServer } = await import('../src/server/http.mjs');
  const fw = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), runner: fakeRunner(() => ({})), port: 0 });
  await new Promise((resolve) => fw.server.listen(0, '127.0.0.1', resolve));
  const port = fw.server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ casePath: outside }),
    });
    assert.equal(res.status, 403);
  } finally {
    await new Promise((resolve) => fw.server.close(resolve));
    fs.rmSync(outside, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('会话：stopOnFailure 截断的 newPage 不得改写 activePage', async () => {
  const root = tmpRoot();
  let call = 0;
  const runner = async (steps, opts = {}) => {
    call += 1;
    const results = call === 1
      ? [{ id: 'f1', action: 'reload', status: 'failed', error: { category: 'TIMEOUT', message: 'x' }, durationMs: 0 }]
      : (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'passed', durationMs: 1 }));
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: results, failed: call === 1 } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'f1', action: 'reload' }, { id: 'np', action: 'newPage', label: 'ghostpage' }]);
  assert.equal(mgr.view(mgr.get(s.id)).activePage, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：被恢复的批次错误进入报告 errorHistory', async () => {
  const root = tmpRoot();
  let call = 0;
  const runner = async (steps, opts = {}) => {
    call += 1;
    if (call === 1) throw new Error('模拟执行器崩溃');
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'passed', durationMs: 1 })), failed: false } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await assert.rejects(() => mgr.addSteps(s.id, [{ id: 'e1', action: 'reload' }]));
  await mgr.addSteps(s.id, [{ id: 'e2', action: 'reload' }]);
  const done = await mgr.finishSession(s.id);
  const report = JSON.parse(fs.readFileSync(done.reportPath.replace(/report\.html$/, 'report.json'), 'utf8'));
  assert.equal(report.status, 'passed');
  assert.equal(report.sessionSummary.errorHistory.length, 1);
  assert.match(report.sessionSummary.errorHistory[0].error.message, /模拟执行器崩溃/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('HTTP：promote 无 secrets 给 warning；sessionId 复用会话 secrets 脱敏', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  const caseFile = path.join(root, '测试用例', 'p.md');
  fs.writeFileSync(caseFile, '# 测试用例模板\n\n- 用例名称：p\n- 被测地址：https://x/\n\n## 操作步骤\n\n1. 打开\n\n## 预期结果\n\n- ok\n', 'utf8');
  const { createFrameworkServer } = await import('../src/server/http.mjs');
  const runner = fakeRunner(() => ({}));
  const fw = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), runner, port: 0 });
  await new Promise((resolve) => fw.server.listen(0, '127.0.0.1', resolve));
  const port = fw.server.address().port;
  try {
    const caseId = fw.registry.list()[0].id;
    const steps = [{ id: 's1', action: 'fill', target: { by: 'label', text: '密码' }, value: 'PlainValue123' }];
    const r1 = await fetch(`http://127.0.0.1:${port}/api/cases/${caseId}/promote`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steps }),
    }).then((r) => r.json());
    assert.ok(r1.warning, '无 secrets 时应给出 warning');
    // 使用服务端同一个 SessionManager（sessionId 才能复用内存 secrets）
    const sess = fw.sessions.create({ options: { secrets: { PW: 'PlainValue123' } } });
    const r2 = await fetch(`http://127.0.0.1:${port}/api/cases/${caseId}/promote`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steps, sessionId: sess.id }),
    }).then((r) => r.json());
    assert.equal(r2.ok, true);
    const plan = JSON.parse(fs.readFileSync(r2.planPath, 'utf8'));
    assert.equal(JSON.stringify(plan).includes('PlainValue123'), false, 'sessionId 复用 secrets 后不应落明文');
    assert.equal(JSON.stringify(plan).includes('{{secret:PW}}'), true);
  } finally {
    await new Promise((resolve) => fw.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('会话：/snapshot 无自动切换时清除旧 autoSwitch', async () => {
  const root = tmpRoot();
  let call = 0;
  const runner = async (steps, opts = {}) => {
    call += 1;
    const results = (steps ?? []).map((s) => (s.id === '__auto_switch__' && call === 2
      ? { id: s.id, action: s.action, status: 'failed', error: { category: 'LOCATOR_NOT_FOUND', message: 'ghost' }, durationMs: 0 }
      : { id: s.id, action: s.action, status: 'passed', durationMs: 1, ...(s.id === 'snapshot' ? { snapshot: 'S' } : {}) }));
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: results, failed: false } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'n1', action: 'newPage', label: 'ghost' }]);
  await mgr.addSteps(s.id, [{ id: 'u1', action: 'reload' }]);
  assert.equal(mgr.view(mgr.get(s.id)).autoSwitch.status, 'failed');
  await mgr.snapshot(s.id);
  assert.equal(mgr.view(mgr.get(s.id)).autoSwitch, undefined, 'snapshot 无自动切换应清除旧记录');
  assert.equal(mgr.view(mgr.get(s.id)).autoSwitchHistory.length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('会话：抛错后紧跟失败批次，errorHistory 仍保留', async () => {
  const root = tmpRoot();
  let call = 0;
  const runner = async (steps, opts = {}) => {
    call += 1;
    if (call === 1) throw new Error('执行器崩溃');
    return { data: { spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'u', title: 't', steps: (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'failed', error: { category: 'TIMEOUT', message: 'x' }, durationMs: 1 })), failed: true } };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await assert.rejects(() => mgr.addSteps(s.id, [{ id: 'e1', action: 'reload' }]));
  await mgr.addSteps(s.id, [{ id: 'e2', action: 'reload' }]);
  const done = await mgr.finishSession(s.id);
  const report = JSON.parse(fs.readFileSync(done.reportPath.replace(/report\.html$/, 'report.json'), 'utf8'));
  assert.equal(report.status, 'failed');
  assert.equal(report.sessionSummary.errorHistory.length, 1);
  assert.match(report.sessionSummary.errorHistory[0].error.message, /执行器崩溃/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('HTTP：不存在的 casePath 返回 404，allowAdHoc 才放行', async () => {
  const root = tmpRoot();
  const { createFrameworkServer } = await import('../src/server/http.mjs');
  const fw = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), runner: fakeRunner(() => ({})), port: 0 });
  await new Promise((resolve) => fw.server.listen(0, '127.0.0.1', resolve));
  const port = fw.server.address().port;
  try {
    const post = (body) => fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await post({ casePath: 'nope/missing.md' })).status, 404);
    assert.equal((await post({ casePath: 'nope/missing.md', allowAdHoc: true })).status, 201);
  } finally {
    await new Promise((resolve) => fw.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP：promote 对 setCookie 等字面量也给 warning', async () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'p.md'), '# 测试用例模板\n\n- 用例名称：p\n- 被测地址：https://x/\n\n## 操作步骤\n\n1. 打开\n\n## 预期结果\n\n- ok\n', 'utf8');
  const { createFrameworkServer } = await import('../src/server/http.mjs');
  const runner = fakeRunner(() => ({}));
  const fw = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), runner, port: 0 });
  await new Promise((resolve) => fw.server.listen(0, '127.0.0.1', resolve));
  const port = fw.server.address().port;
  try {
    const caseId = fw.registry.list()[0].id;
    const steps = [{ id: 's1', action: 'setCookie', name: 'token', value: 'PlainToken123' }];
    const res = await fetch(`http://127.0.0.1:${port}/api/cases/${caseId}/promote`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ steps }),
    }).then((r) => r.json());
    assert.ok(res.warning, '非 fill 类字面量也应给 warning');
  } finally {
    await new Promise((resolve) => fw.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('报告：verified 徽标样式存在，覆盖率含 failed', async () => {
  const { renderHtmlReport, summarizeSession } = await import('../src/core/report.mjs');
  const result = {
    name: 't', status: 'passed', stats: { tests: 1, passed: 1, failed: 0, errored: 0, rows: 1, rowPassed: 1, rowFailed: 0, flaky: 0, durationMs: 1 },
    finishedAt: 'now',
    expectations: [{ text: 'e1', status: 'verified' }, { text: 'e2', status: 'failed' }],
    results: [{ name: 't', status: 'passed', stats: { rows: 1, passed: 1, failed: 0, flaky: 0, durationMs: 1 }, rows: [{ rowIndex: null, status: 'passed', attempts: 1, steps: [] }] }],
  };
  const s = summarizeSession(result);
  assert.deepEqual(s.coverage, { total: 2, verified: 1, failed: 1, unverified: 0, blocked: 0 });
  result.sessionSummary = s;
  const html = renderHtmlReport(result);
  assert.ok(!/异常<\/span><\/li>/.test(html.split('预期结果覆盖率')[1] ?? ''), 'verified 不应显示为异常');
  assert.ok(html.includes('已验证'));
});
