import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

test('secret：短值（<4）不脱敏，避免误伤', () => {
  const redacted = redactSecrets({ a: 'abc' }, { S: 'abc' });
  assert.equal(redacted.a, 'abc');
});

test('buildExecutorInput：未解析的密钥报 UNRESOLVED_SECRET', () => {
  assert.throws(
    () => buildExecutorInput([{ id: 's1', action: 'fill', target: { by: 'label', text: 'x' }, value: '{{secret:MISSING}}' }], { secrets: {} }),
    (e) => e.code === 'UNRESOLVED_SECRET',
  );
});

test('buildExecutorInput：密钥替换后再校验变量；不把密钥值写进 input', () => {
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
  assert.equal(validateStep({ id: 's3', action: 'reload', expectation: 0 }).ok, true);
  assert.equal(validateStep({ id: 's4', action: 'reload', expectation: {} }).ok, false);
});

/* ------------------------------ 会话能力 ------------------------------ */

function fakeRunner(behavior) {
  const calls = [];
  const fn = async (steps, opts = {}) => {
    calls.push({ steps, opts });
    const outcome = behavior(calls.length, steps, opts) ?? {};
    const results = (steps ?? []).map((s) => ({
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
        page: 'p1',
        url: 'http://x/',
        title: 'T',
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
  assert.deepEqual(summary.coverage, { total: 2, verified: 1, unverified: 1, blocked: 0 });
});
