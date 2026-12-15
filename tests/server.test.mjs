import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SessionManager } from '../src/server/sessions.mjs';
import { createFrameworkServer, buildCaseRegistry } from '../src/server/http.mjs';
import { scanWorkspace, applyWorkspace } from '../src/core/workspace.mjs';

/* ------------------------------- 假 runner ------------------------------- */

/**
 * 假 runner：模拟 executeSteps 的返回结构，并记录调用参数。
 * behavior(callIndex, steps, opts) → { failed, steps?:[] }
 */
function fakeRunner(behavior) {
  const calls = [];
  const fn = async (steps, opts = {}) => {
    calls.push({ steps, opts });
    const outcome = behavior(calls.length, steps, opts) ?? {};
    const results = (steps ?? []).map((s) => ({
      id: s.id,
      action: s.action,
      status: outcome.failed ? 'failed' : 'passed',
      durationMs: 3,
      ...(outcome.failed ? { error: { category: 'TIMEOUT', message: 'boom', retryable: true } } : {}),
      ...(s.handoff || s.action === 'handoff' ? { handoff: { reason: 'captcha' } } : {}),
    }));
    return {
      data: {
        spaceId: 42,
        spaceName: opts.spaceName,
        page: 'p1',
        url: outcome.url ?? 'http://example.test/',
        title: outcome.title ?? 'T',
        steps: results,
        failed: Boolean(outcome.failed),
        softFailures: [],
      },
    };
  };
  fn.calls = calls;
  return fn;
}

const TMP_DIRS = [];
after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

function tmpDir(prefix = 'nl-ego-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  TMP_DIRS.push(dir);
  return dir;
}

/* ------------------------------- SessionManager ------------------------------- */

test('会话：创建 → 累积步骤 → 收尾', async () => {
  const root = tmpDir();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });

  const s = mgr.create({ casePath: 'x.md' });
  assert.equal(s.status, 'created');
  assert.equal(s.steps.length, 0);
  assert.equal(s.executed, false);

  const after1 = await mgr.addSteps(s.id, [{ id: 'a', action: 'goto', url: 'http://x' }]);
  assert.equal(after1.status, 'created');
  assert.equal(after1.steps.length, 1);
  assert.equal(after1.executed, true, '已执行应可与未执行区分');
  assert.equal(after1.spaceId, 42);

  const after2 = await mgr.addSteps(s.id, [{ id: 'b', action: 'reload' }]);
  assert.equal(after2.steps.length, 2, '步骤应跨批次累积');
  assert.equal(after2.submittedSteps?.length ?? 2, 2);

  // 同一 spaceName 贯穿所有调用（跨请求复用 Space）
  const names = new Set(runner.calls.map((c) => c.opts.spaceName));
  assert.equal(names.size, 1);

  const done = await mgr.finishSession(s.id);
  assert.equal(done.status, 'finished');
  // 收尾时最后一批调用 finish:true
  assert.equal(runner.calls.at(-1).opts.finish, true);
});

test('会话：失败不关闭会话，可继续', async () => {
  const root = tmpDir();
  const runner = fakeRunner((n) => (n === 1 ? { failed: true } : {}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  const r1 = await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  assert.equal(r1.status, 'created', '失败后会话应可继续');
  const r2 = await mgr.addSteps(s.id, [{ id: 'b', action: 'reload' }]);
  assert.equal(r2.status, 'created');
});

test('会话：handoff 进入 waiting_human', async () => {
  const root = tmpDir();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  const r = await mgr.addSteps(s.id, [{ id: 'a', action: 'handoff' }]);
  assert.equal(r.status, 'waiting_human');
  assert.equal(r.handoff?.reason, 'captcha');
});

test('会话：已结束的会话拒绝新步骤', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({});
  await mgr.finishSession(s.id);
  await assert.rejects(() => mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]), (e) => e.code === 'SESSION_CLOSED');
});

test('会话：导出可重放计划', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({ casePath: 'a/b.md' });
  await mgr.addSteps(s.id, [{ id: 'a', action: 'goto', url: 'http://x' }]);
  const plan = mgr.exportPlan(s.id, { name: '录制结果' });
  assert.equal(plan.name, '录制结果');
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].action, 'goto');
});

test('会话：快照', async () => {
  const root = tmpDir();
  const runner = fakeRunner(() => ({}));
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  const snap = await mgr.snapshot(s.id);
  assert.equal(snap.sessionId, s.id);
  assert.equal(runner.calls.at(-1).steps[0].action, 'snapshot');
});

test('会话：产物落盘（session.json）', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  assert.ok(fs.existsSync(path.join(s.dir, 'session.json')));
  const stored = JSON.parse(fs.readFileSync(path.join(s.dir, 'session.json'), 'utf8'));
  assert.equal(stored.id, s.id);
});

test('会话：收尾产物（report.html / steps.jsonl / report.json）', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({ casePath: 'demo.md' });
  await mgr.addSteps(s.id, [{ id: 'a', action: 'reload', intent: '刷新' }]);
  const done = await mgr.finishSession(s.id);
  assert.ok(done.reportPath);
  assert.ok(fs.existsSync(path.join(s.dir, 'report.html')));
  assert.ok(fs.existsSync(path.join(s.dir, 'steps.jsonl')));
  assert.ok(fs.existsSync(path.join(s.dir, 'report.json')));
});

/* ------------------------------- HTTP 服务 ------------------------------- */

test('HTTP：health / meta / 404', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const health = await fetch(`${info.url}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.ok('ego' in health);

    const meta = await fetch(`${info.url}/api/meta`).then((r) => r.json());
    assert.ok(meta.capabilities.actions >= 60);

    const missing = await fetch(`${info.url}/api/nope`);
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});

test('HTTP：会话生命周期端到端', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'demo.md'), '# 测试用例模板\n\n- 用例名称：demo\n- 被测地址：https://x/\n\n## 操作步骤\n\n1. 打开\n\n## 预期结果\n\n- ok\n', 'utf8');
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const created = await fetch(`${info.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ casePath: '测试用例/demo.md' }),
    }).then((r) => r.json());
    assert.ok(created.id);

    const stepRes = await fetch(`${info.url}/api/sessions/${created.id}/steps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ steps: [{ id: 'a', action: 'goto', url: 'http://x' }] }),
    });
    const after = await stepRes.json();
    assert.equal(after.steps.length, 1);

    const snap = await fetch(`${info.url}/api/sessions/${created.id}/snapshot`).then((r) => r.json());
    assert.equal(snap.sessionId, created.id);

    const finished = await fetch(`${info.url}/api/sessions/${created.id}/finish`, { method: 'POST' }).then((r) => r.json());
    assert.equal(finished.status, 'finished');

    const artifacts = await fetch(`${info.url}/api/sessions/${created.id}/artifacts`).then((r) => r.json());
    assert.ok(artifacts.files.some((f) => f.path === 'report.html'));
  } finally {
    await app.close();
  }
});

test('HTTP：StepIR 校验失败返回 422', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const created = await fetch(`${info.url}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json());
    const res = await fetch(`${info.url}/api/sessions/${created.id}/steps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ steps: [{ id: 'a', action: 'teleport' }] }),
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.error.code, 'STEPS_INVALID');
    assert.ok(body.issues.length > 0);
  } finally {
    await app.close();
  }
});

test('HTTP：会话不存在返回 404', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const res = await fetch(`${info.url}/api/sessions/sess_nope`);
    assert.equal(res.status, 404);
  } finally {
    await app.close();
  }
});

test('HTTP：用例注册表与读取', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '业务中台', '资信中心', '资信开户', '测试用例'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '业务中台', '资信中心', '资信开户', '测试用例', 'demo.md'),
    '# 模板\n- 用例名称：demo\n- 被测地址：https://x\n## 操作步骤\n1. 打开页面\n## 预期结果\n- 看到标题\n',
    'utf8',
  );
  const registry = buildCaseRegistry(root);
  const list = registry.list();
  assert.equal(list.length, 1);
  assert.ok(list[0].id.startsWith('case_'));

  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const cases = await fetch(`${info.url}/api/cases`).then((r) => r.json());
    assert.ok(cases.cases.some((c) => c.relPath.endsWith('demo.md')));
    const one = await fetch(`${info.url}/api/cases/${list[0].id}`).then((r) => r.json());
    assert.equal(one.case.name, 'demo');
    assert.equal(one.steps.length, 1);
  } finally {
    await app.close();
  }
});

test('HTTP：promote 写入计划文件', async () => {
  const root = tmpDir();
  const caseDir = path.join(root, '测试用例');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, 'demo.md'), '# t\n## 操作步骤\n1. x\n', 'utf8');
  const registry = buildCaseRegistry(root);
  const id = registry.list()[0].id;

  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const res = await fetch(`${info.url}/api/cases/${id}/promote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ steps: [{ id: 's1', action: 'goto', url: 'http://x' }] }),
    }).then((r) => r.json());
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(res.planPath));
    const plan = JSON.parse(fs.readFileSync(res.planPath, 'utf8'));
    assert.equal(plan.steps.length, 1);
  } finally {
    await app.close();
  }
});

test('HTTP：资产引用扫描端点', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '业务语义'), { recursive: true });
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '业务语义', '登录.semantic.md'), '---\nname: 登录\n---\n打开页面\n', 'utf8');
  fs.writeFileSync(path.join(root, '测试用例', 'a.md'), '# t\n## 操作步骤\n1. {{登录}}\n', 'utf8');

  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const res = await fetch(`${info.url}/api/assets/${encodeURIComponent('登录')}/references?kind=semantics`).then((r) => r.json());
    assert.equal(res.name, '登录');
    assert.ok(res.references.some((x) => x.type === 'case'));
  } finally {
    await app.close();
  }
});

test('HTTP：workspace scan / apply', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'a.md'), '# t\n## 操作步骤\n1. x\n', 'utf8');
  fs.writeFileSync(path.join(root, '测试用例', 'a.plan.json'), JSON.stringify({ steps: [{ id: 's1', action: 'reload' }] }), 'utf8');

  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const scan = await fetch(`${info.url}/api/workspace/scan`, { method: 'POST' }).then((r) => r.json());
    assert.equal(scan.cases.length, 1);

    const applied = await fetch(`${info.url}/api/workspace/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ suitePath: path.join(root, 'suite.json') }),
    }).then((r) => r.json());
    assert.equal(applied.tests, 1);
    assert.ok(fs.existsSync(applied.path));
  } finally {
    await app.close();
  }
});

/* ------------------------------- workspace ------------------------------- */

test('workspace：scan 识别 plan 关联', () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'a.md'), '# t\n## 操作步骤\n1. x\n', 'utf8');
  fs.writeFileSync(path.join(root, '测试用例', 'a.plan.json'), '{"steps":[]}', 'utf8');
  fs.mkdirSync(path.join(root, '业务语义'), { recursive: true });
  fs.writeFileSync(path.join(root, '业务语义', 's.semantic.md'), '---\nname: s\n---\nx\n', 'utf8');

  const scan = scanWorkspace(root);
  assert.equal(scan.cases.length, 1);
  assert.ok(scan.cases[0].plan?.endsWith('a.plan.json'));
  assert.equal(scan.semantics.length, 1);
});

test('workspace：apply 幂等', () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'a.md'), '# t\n## 操作步骤\n1. x\n', 'utf8');
  fs.writeFileSync(path.join(root, '测试用例', 'a.plan.json'), '{"steps":[{"id":"s1","action":"reload"}]}', 'utf8');

  const first = applyWorkspace(root);
  assert.equal(first.changed, true);
  const second = applyWorkspace(root);
  assert.equal(second.changed, false, '内容不变不应重写');
});

test('workspace：无 plan 的用例被跳过并说明原因', () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'a.md'), '# t\n## 操作步骤\n1. x\n', 'utf8');
  const r = applyWorkspace(root);
  assert.equal(r.suite.tests.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /NO_PLAN/);
});

test('会话：并发请求被串行化（同一 Space 不并行输入）', async () => {
  const root = tmpDir();
  let inFlight = 0;
  let maxInFlight = 0;
  const runner = async (steps, opts = {}) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 30));
    inFlight -= 1;
    return {
      data: {
        spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'http://x', title: 't',
        steps: (steps ?? []).map((s) => ({ id: s.id, action: s.action, status: 'passed', durationMs: 1 })),
        failed: false, softFailures: [],
      },
    };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await Promise.all([
    mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]),
    mgr.addSteps(s.id, [{ id: 'b', action: 'reload' }]),
    mgr.addSteps(s.id, [{ id: 'c', action: 'reload' }]),
  ]);
  assert.equal(maxInFlight, 1, '同一会话的 runner 调用应串行');
  const view = mgr.get(s.id);
  assert.equal(view.steps.length, 3);
});

test('会话：finish:true 不死锁（steps 与 finish 同批）', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({});
  const done = await Promise.race([
    mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }], { finish: true }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('deadlock')), 2000)),
  ]);
  assert.equal(done.status, 'finished');
});

test('会话：cancel 后批次结果不覆盖取消状态', async () => {
  const root = tmpDir();
  let release;
  const gate = new Promise((r) => { release = r; });
  const runner = async (steps, opts = {}) => {
    await gate; // 卡住批次
    return {
      data: {
        spaceId: 1, spaceName: opts.spaceName, page: 'p1', url: 'http://x', title: 't',
        steps: (steps ?? []).map((x) => ({ id: x.id, action: x.action, status: 'passed', durationMs: 1 })),
        failed: false, softFailures: [],
      },
    };
  };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  const batch = mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  await new Promise((r) => setTimeout(r, 30));
  await mgr.cancel(s.id);
  release();
  const view = await batch;
  assert.equal(view.status, 'cancelled', '取消后批次不得把状态改回 created');
  // 取消后新批次被拒绝
  await assert.rejects(() => mgr.addSteps(s.id, [{ id: 'b', action: 'reload' }]), (e) => e.code === 'SESSION_CLOSED');
});

test('会话：error 会话的收尾报告不得为 passed', async () => {
  const root = tmpDir();
  const runner = async () => { throw Object.assign(new Error('ego 崩溃'), { code: 'EGO_SESSION_ERROR' }); };
  const mgr = new SessionManager({ runner, runsRoot: root });
  const s = mgr.create({});
  await assert.rejects(() => mgr.addSteps(s.id, [{ id: 'a', action: 'reload' }]));
  const done = await mgr.finishSession(s.id);
  assert.equal(done.status, 'finished');
  const report = JSON.parse(fs.readFileSync(path.join(s.dir, 'report.json'), 'utf8'));
  assert.equal(report.status, 'error', 'error 会话报告必须是 error');
  assert.equal(report.stats.errored, 1);
});

test('HTTP：非法 URL 编码返回 400 而不是 500', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const res = await fetch(`${info.url}/api/cases/%E0%A4%A`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, 'INVALID_PATH');
  } finally {
    await app.close();
  }
});

test('HTTP：建会话返回真实 spaceId 与 page（方案 §7.2）', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const created = await fetch(`${info.url}/api/sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }).then((r) => r.json());
    assert.equal(created.spaceId, 42, '建会话应初始化 Space 并返回 spaceId');
    assert.equal(created.page, 'p1');
  } finally {
    await app.close();
  }
});

test('HTTP：/api/cases 每次请求重新扫描（rescan 不被快照吞掉）', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  try {
    const first = await fetch(`${info.url}/api/cases`).then((r) => r.json());
    assert.equal(first.cases.length, 0);
    fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
    fs.writeFileSync(path.join(root, '测试用例', 'new.md'), '# t\n## 操作步骤\n1. x\n', 'utf8');
    const second = await fetch(`${info.url}/api/cases`).then((r) => r.json());
    assert.equal(second.cases.length, 1, '新增用例应被下次请求看到');
  } finally {
    await app.close();
  }
});


/* ------------------------------- 安全与健壮性 ------------------------------- */

import http from 'node:http';

function rawRequest(port, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: text }));
      res.on('error', () => resolve({ status: res.statusCode, body: text }));
    });
    req.on('error', (error) => resolve({ status: 0, error: error.code }));
    if (body) req.write(body);
    req.end();
  });
}

test('HTTP：拒绝非本机 Host 与跨源 Origin', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  const port = Number(new URL(info.url).port);
  try {
    const badHost = await rawRequest(port, { path: '/api/health', headers: { Host: 'evil.example.com' } });
    assert.equal(badHost.status, 403);
    const badOrigin = await rawRequest(port, { path: '/api/health', headers: { Origin: 'http://evil.example.com' } });
    assert.equal(badOrigin.status, 403);
    const ok = await rawRequest(port, { path: '/api/health', headers: { Origin: 'http://127.0.0.1:1234' } });
    assert.equal(ok.status, 200);
  } finally {
    await app.close();
  }
});

test('HTTP：非 JSON 写请求 415、坏 JSON 400、超大 413', async () => {
  const root = tmpDir();
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: path.join(root, 'runs'), port: 0, runner: fakeRunner(() => ({})) });
  const info = await app.listen();
  const port = Number(new URL(info.url).port);
  try {
    const text = await rawRequest(port, {
      method: 'POST', path: '/api/sessions',
      headers: { 'content-type': 'text/plain', 'content-length': 1 }, body: 'x',
    });
    assert.equal(text.status, 415);

    const badJson = await rawRequest(port, {
      method: 'POST', path: '/api/sessions',
      headers: { 'content-type': 'application/json', 'content-length': 5 }, body: '{bad}',
    });
    assert.equal(badJson.status, 400);
    assert.equal(JSON.parse(badJson.body).error.code, 'INVALID_JSON');

    const huge = JSON.stringify({ x: 'a'.repeat(1024 * 1024 + 10) });
    const big = await rawRequest(port, {
      method: 'POST', path: '/api/sessions',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(huge) }, body: huge,
    });
    assert.equal(big.status, 413);
  } finally {
    await app.close();
  }
});

test('会话：取消后 finish 不得变成 finished/通过', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({});
  await mgr.cancel(s.id);
  const done = await mgr.finishSession(s.id);
  assert.equal(done.status, 'cancelled');
});

test('会话：空会话 finish 报告为 failed（0 步骤不能报通过）', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = mgr.create({});
  await mgr.finishSession(s.id);
  const report = JSON.parse(fs.readFileSync(path.join(s.dir, 'report.json'), 'utf8'));
  assert.equal(report.status, 'failed');
  assert.equal(report.stats.passed, 0);
});

test('会话：活跃会话上限返回 SESSION_LIMIT', async () => {
  const root = tmpDir();
  const mgr = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root, maxActiveSessions: 1 });
  mgr.create({});
  assert.throws(() => mgr.create({}), (e) => e.code === 'SESSION_LIMIT');
});

test('会话：页面别名跨批次传递（HTTP 主路径）', async () => {
  const root = tmpDir();
  const runner = fakeRunner(() => ({}));
  const original = runner;
  const aliasRunner = async (steps, opts = {}) => {
    const result = await original(steps, opts);
    const hasNewPage = (steps ?? []).some((x) => x.action === 'newPage' && x.label);
    if (hasNewPage) result.data.pageAliases = { second: 'p2' };
    return result;
  };
  aliasRunner.calls = runner.calls;
  const mgr = new SessionManager({ runner: aliasRunner, runsRoot: root });
  const s = mgr.create({});
  await mgr.addSteps(s.id, [{ id: 'a', action: 'newPage', label: 'second' }]);
  await mgr.addSteps(s.id, [{ id: 'b', action: 'switchPage', label: 'second' }]);
  const secondCall = runner.calls.at(-1);
  assert.deepEqual(secondCall.opts.pageAliases, { second: 'p2' }, '第二批应收到持久化的别名');
});

test('会话：服务重启后可从 session.json 恢复查询', async () => {
  const root = tmpDir();
  const first = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const s = first.create({});
  await first.addSteps(s.id, [{ id: 'a', action: 'reload' }]);
  await first.finishSession(s.id);
  const second = new SessionManager({ runner: fakeRunner(() => ({})), runsRoot: root });
  const recovered = second.get(s.id);
  assert.equal(recovered.status, 'finished');
  assert.equal(recovered.steps.length, 1);
});

test('资产解析：显式工作区边界不会被浅层用例上溯逃逸', async () => {
  const { inferLevelDirs } = await import('../src/assets/resolver.mjs');
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '测试用例'), { recursive: true });
  fs.writeFileSync(path.join(root, '测试用例', 'a.md'), '# t\n', 'utf8');
  const levels = inferLevelDirs(path.join(root, '测试用例', 'a.md'), { boundary: root });
  assert.equal(levels.length, 1, '工作区根之外的目录不应被当作 public/domain 层级');
  assert.equal(path.resolve(levels[0].dir), path.resolve(root));
});
