import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCsv, parseJsonDataset, applyRow, collectVariables, expandByDataset } from '../src/core/dataset.mjs';
import { runTest, runSuite, filterByTags, filterByName } from '../src/core/runner.mjs';
import { renderConsoleSummary, renderHtmlReport } from '../src/core/report.mjs';

/* ------------------------------ dataset ------------------------------ */

test('CSV 解析：基本行/列', () => {
  const r = parseCsv('名字,额度\n张三,100\n李四,200\n');
  assert.deepEqual(r.columns, ['名字', '额度']);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows[0], { 名字: '张三', 额度: '100' });
});

test('CSV 解析：引号与转义', () => {
  const r = parseCsv('a,b\n"含,逗号","含""引号"""\n');
  assert.deepEqual(r.rows[0], { a: '含,逗号', b: '含"引号"' });
});

test('CSV 解析：列数不一致报错', () => {
  assert.throws(() => parseCsv('a,b\n1,2,3\n'), (e) => e.code === 'DATASET_INVALID');
});

test('JSON 数据集：对象数组', () => {
  const r = parseJsonDataset('[{"a":"1"},{"a":"2","b":"3"}]');
  assert.deepEqual(r.columns, ['a', 'b']);
  assert.equal(r.rows[0].b, '');
  assert.equal(r.rows[1].b, '3');
});

test('变量收集与替换', () => {
  const step = { id: 's1', action: 'fill', value: '{{名字}}', target: { by: 'label', text: '{{标签}}' } };
  assert.deepEqual(collectVariables(step).sort(), ['名字', '标签'].sort());
  const { value, missing } = applyRow(step, { 名字: '张三' });
  assert.equal(value.value, '张三');
  assert.deepEqual(value.target.text, '{{标签}}');
  assert.deepEqual(missing, ['标签']);
});

test('数据集展开为逐行单元', () => {
  const steps = [{ id: 's1', action: 'fill', value: '{{名字}}' }];
  const units = expandByDataset(steps, { columns: ['名字'], rows: [{ 名字: 'A' }, { 名字: 'B' }] });
  assert.equal(units.length, 2);
  assert.equal(units[1].steps[0].value, 'B');
  assert.equal(units[0].rowIndex, 0);
});

test('无数据集时返回单单元', () => {
  const units = expandByDataset([{ id: 's1', action: 'reload' }], null);
  assert.equal(units.length, 1);
  assert.equal(units[0].rowIndex, null);
});

/* ------------------------------ runner ------------------------------ */

/** 假 runner：可控制成功/失败 */
function fakeRunner(behavior) {
  const calls = [];
  const fn = async (steps, options) => {
    calls.push({ steps, options });
    const outcome = behavior(steps, options, calls.length);
    return { data: { steps: outcome.failed ? [{ id: 'x', action: 'click', status: 'failed', error: { category: 'TIMEOUT', message: 'boom' }, durationMs: 5 }] : [{ id: 'x', action: 'click', status: 'passed', durationMs: 5 }], failed: outcome.failed } };
  };
  fn.calls = calls;
  return fn;
}

test('runTest：全部通过', async () => {
  const runner = fakeRunner(() => ({ failed: false }));
  const r = await runTest({ name: 't1', steps: [{ id: 's1', action: 'reload' }] }, runner);
  assert.equal(r.status, 'passed');
  assert.equal(r.stats.rows, 1);
  assert.equal(r.stats.flaky, 0);
});

test('runTest：数据驱动逐行执行', async () => {
  const runner = fakeRunner(() => ({ failed: false }));
  const dataset = { columns: ['n'], rows: [{ n: 'A' }, { n: 'B' }] };
  const r = await runTest({ name: 't2', steps: [{ id: 's1', action: 'reload' }], dataset }, runner);
  assert.equal(r.stats.rows, 2);
  assert.equal(runner.calls.length, 2);
  assert.ok(runner.calls[0].options.spaceName.startsWith('t2'));
});

test('runTest：重试后通过记为 flaky', async () => {
  let n = 0;
  const runner = fakeRunner(() => ({ failed: n++ === 0 }));
  const r = await runTest({ name: 't3', steps: [{ id: 's1', action: 'reload' }], options: { retries: 1 } }, runner);
  assert.equal(r.status, 'passed');
  assert.equal(r.rows[0].attempts, 2);
  assert.equal(r.rows[0].flaky, true);
  assert.equal(r.stats.flaky, 1);
});

test('runTest：重试耗尽仍失败', async () => {
  const runner = fakeRunner(() => ({ failed: true }));
  const r = await runTest({ name: 't4', steps: [{ id: 's1', action: 'reload' }], options: { retries: 2 } }, runner);
  assert.equal(r.status, 'failed');
  assert.equal(r.rows[0].attempts, 3);
  assert.equal(r.rows[0].error.category, 'TIMEOUT');
});

test('runTest：runner 抛错记为失败', async () => {
  const runner = async () => { throw Object.assign(new Error('ego 崩溃'), { code: 'ENVIRONMENT' }); };
  const r = await runTest({ name: 't5', steps: [{ id: 's1', action: 'reload' }] }, runner);
  assert.equal(r.status, 'failed');
  assert.equal(r.rows[0].error.code, 'ENVIRONMENT');
});

test('runSuite：钩子执行顺序', async () => {
  const events = [];
  const runner = fakeRunner(() => ({ failed: false }));
  const hooks = {
    beforeAll: async () => events.push('beforeAll'),
    beforeEach: async () => events.push('beforeEach'),
    afterEach: async () => events.push('afterEach'),
    afterAll: async () => events.push('afterAll'),
  };
  const suite = {
    name: 's',
    tests: [
      { name: 'a', steps: [{ id: 's1', action: 'reload' }] },
      { name: 'b', steps: [{ id: 's1', action: 'reload' }] },
    ],
  };
  const r = await runSuite(suite, runner, hooks);
  assert.equal(r.status, 'passed');
  assert.deepEqual(events, ['beforeAll', 'beforeEach', 'afterEach', 'beforeEach', 'afterEach', 'afterAll']);
});

test('runSuite：部分失败汇总', async () => {
  let n = 0;
  const runner = fakeRunner(() => ({ failed: n++ === 1 }));
  const suite = {
    name: 's',
    tests: [
      { name: 'a', steps: [{ id: 's1', action: 'reload' }] },
      { name: 'b', steps: [{ id: 's1', action: 'reload' }] },
    ],
  };
  const r = await runSuite(suite, runner);
  assert.equal(r.status, 'failed');
  assert.equal(r.stats.tests, 2);
  assert.equal(r.stats.passed, 1);
  assert.equal(r.stats.failed, 1);
});

test('runSuite：测试异常不影响其它测试', async () => {
  let n = 0;
  const runner = async () => {
    if (n++ === 0) throw new Error('boom');
    return { data: { steps: [], failed: false } };
  };
  const suite = { name: 's', tests: [{ name: 'a', steps: [{ id: 's1', action: 'reload' }] }, { name: 'b', steps: [{ id: 's1', action: 'reload' }] }] };
  const r = await runSuite(suite, runner);
  assert.equal(r.stats.tests, 2);
  assert.ok(r.results.some((x) => x.status === 'passed'));
});

test('筛选：标签与名称', () => {
  const tests = [
    { name: '登录测试', options: { tags: ['smoke'] } },
    { name: '开户测试', options: { tags: ['regression'] } },
  ];
  assert.equal(filterByTags(tests, ['smoke']).length, 1);
  assert.equal(filterByTags(tests, []).length, 2);
  assert.equal(filterByName(tests, '开户').length, 1);
});

/* ------------------------------ report ------------------------------ */

function sampleResult() {
  return {
    name: 'demo',
    status: 'failed',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    stats: { tests: 1, passed: 0, failed: 1, errored: 0, rows: 1, rowPassed: 0, rowFailed: 1, flaky: 0, durationMs: 1234 },
    results: [
      {
        name: 't',
        status: 'failed',
        stats: { rows: 1, passed: 0, failed: 1, flaky: 0, durationMs: 1234 },
        rows: [
          {
            rowIndex: null,
            status: 'failed',
            attempts: 1,
            steps: [
              { id: 's1', action: 'goto', status: 'passed', durationMs: 10, intent: '打开' },
              {
                id: 's2', action: 'click', status: 'failed', durationMs: 20, intent: '点击',
                error: { category: 'LOCATOR_NOT_FOUND', message: '未找到 <button>' },
                escalation: [{ round: 'R0', result: 'no-effect' }],
                evidence: { url: 'http://x', title: 'X', interactive: [], console: [], network: [] },
              },
            ],
          },
        ],
      },
    ],
  };
}

test('控制台摘要包含失败步骤与分类', () => {
  const text = renderConsoleSummary(sampleResult());
  assert.ok(text.includes('demo'));
  assert.ok(text.includes('LOCATOR_NOT_FOUND'));
  assert.ok(text.includes('s2'));
});

test('HTML 报告转义与结构', () => {
  const html = renderHtmlReport(sampleResult());
  assert.ok(html.includes('<!doctype html>'));
  assert.ok(html.includes('&lt;button&gt;'), '错误信息中的尖括号应被转义');
  assert.ok(html.includes('交互升级'));
  assert.ok(html.includes('失败现场'));
});

/* ------------------------------ 附件与重试 ------------------------------ */

import { resolveAttachments } from '../src/core/dataset.mjs';
import fsx from 'node:fs';
import osx from 'node:os';
import pathx from 'node:path';
import { classifyError, isRetryable } from '../src/ego/runtime/executor.mjs';

test('附件解析：{{附件:名}} → 绝对路径', () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'nl-ego-files-'));
  fsx.writeFileSync(pathx.join(dir, 'a.png'), 'x');
  const steps = [{ id: 's1', action: 'setInputFiles', files: ['{{附件:a.png}}'] }];
  try {
    const out = resolveAttachments(steps, dir);
    assert.equal(out[0].files[0], pathx.join(dir, 'a.png'));
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('附件解析：缺文件报 ASSET_NOT_FOUND', () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'nl-ego-files-'));
  const steps = [{ id: 's1', action: 'setInputFiles', files: ['{{附件:nope.png}}'] }];
  try {
    assert.throws(() => resolveAttachments(steps, dir), (e) => e.code === 'ASSET_NOT_FOUND');
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('附件解析：路径越界报 ASSET_INVALID', () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'nl-ego-files-'));
  const steps = [{ id: 's1', action: 'setInputFiles', files: ['{{附件:../escape.png}}'] }];
  try {
    assert.throws(() => resolveAttachments(steps, dir), (e) => e.code === 'ASSET_INVALID');
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('错误分类：可重试与不可重试', () => {
  assert.equal(classifyError(new Error('Timeout 5000ms exceeded')).retryable, true);
  assert.equal(classifyError(new Error('net::ERR_CONNECTION_RESET')).retryable, true);
  assert.equal(classifyError(Object.assign(new Error('x'), { code: 'PAGE_UNHEALTHY' })).retryable, true);
  assert.equal(classifyError(Object.assign(new Error('x'), { code: 'ASSERTION_MISMATCH' })).retryable, false);
  assert.equal(classifyError(new Error('matched 0 elements')).retryable, false);
  assert.equal(classifyError(Object.assign(new Error('x'), { code: 'FRONTEND_MODULE_ERROR' })).systemDefect, true);
  assert.equal(isRetryable({ category: 'TIMEOUT' }), true);
  assert.equal(isRetryable({ category: 'TIMEOUT' }, { transient: false }), false, 'ego transient=false 优先');
  assert.equal(isRetryable({ category: 'ASSERTION_MISMATCH' }, { transient: true }), true, 'ego transient=true 优先');
});

test('执行器输入：stopOnFailure 与 strictSoft 透传', async () => {
  const { buildExecutorInput } = await import('../src/ego/execute.mjs');
  const input = buildExecutorInput([{ id: 's1', action: 'reload' }], { stopOnFailure: false, strictSoft: false });
  assert.equal(input.stopOnFailure, false);
  assert.equal(input.options.strictSoft, false);
  const def = buildExecutorInput([{ id: 's1', action: 'reload' }], {});
  assert.equal(def.stopOnFailure, true);
});

test('软断言：默认让用例失败，strictSoft:false 放宽', async () => {
  const runner = async () => ({
    data: {
      steps: [{ id: 'x', action: 'assert', status: 'soft-failed', durationMs: 1, error: { category: 'ASSERTION_MISMATCH' } }],
      failed: false,
      softFailed: true,
      softFailures: ['x'],
    },
  });
  const strict = await runTest({ name: 't', steps: [{ id: 's1', action: 'reload' }] }, runner);
  assert.equal(strict.status, 'failed', '默认严格：软失败让用例失败');
  const loose = await runTest({ name: 't', steps: [{ id: 's1', action: 'reload' }], options: { strictSoft: false } }, runner);
  assert.equal(loose.status, 'passed', 'strictSoft:false 仅记录');
});

test('表达式求值：IIFE 与函数定义都能正确执行', async () => {
  const { evalWithArg } = await import('../src/ego/runtime/eval.mjs');
  const page = {
    evaluate: async (source, arg) => {
      if (typeof source === 'function') return source(arg);
      // eslint-disable-next-line no-new-func
      return new Function('__arg', `return (${source});`)(arg);
    },
  };
  assert.equal(await evalWithArg(page, '(() => 1 + 1)()'), 2);
  assert.equal(await evalWithArg(page, '(function () { return 2; })()'), 2);
  assert.equal(await evalWithArg(page, '() => 5'), 5);
  assert.equal(await evalWithArg(page, '(x) => x + 1', 4), 5);
});

test('资产解析：无工作区边界时不会上溯到用户目录', async () => {
  const { inferLevelDirs, resolveAsset } = await import('../src/assets/resolver.mjs');
  const base = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'nl-ego-escape-'));
  const ws = pathx.join(base, 'rv-ws');
  fsx.mkdirSync(pathx.join(ws, '测试用例'), { recursive: true });
  fsx.mkdirSync(pathx.join(base, '业务语义'), { recursive: true });
  fsx.writeFileSync(pathx.join(ws, '测试用例', 'a.md'), '# t\n', 'utf8');
  fsx.writeFileSync(pathx.join(base, '业务语义', '外层.semantic.md'), '---\nname: 外层\n---\nx\n', 'utf8');
  try {
    const levels = inferLevelDirs(pathx.join(ws, '测试用例', 'a.md'));
    assert.equal(levels.length, 1, '无边界时只保留用例自身层级');
    assert.throws(
      () => resolveAsset({ caseFilePath: pathx.join(ws, '测试用例', 'a.md'), kind: 'semantics', ref: '外层' }),
      (e) => e.code === 'ASSET_NOT_FOUND',
    );
  } finally {
    fsx.rmSync(base, { recursive: true, force: true });
  }
});

test('视觉：update 覆盖已有基线', async () => {
  const { evaluateVisual } = await import('../src/core/visual.mjs');
  const actual = Buffer.from('x');
  const r = evaluateVisual({ actual, baseline: Buffer.from('y'), update: true });
  assert.equal(r.status, 'updated');
});

test('console 时间窗：withinMs / since 使用接收时间', async () => {
  const { inTimeWindow } = await import('../src/ego/runtime/assertions.mjs');
  const now = Date.now();
  assert.equal(inTimeWindow(now - 5000, { withinMs: 1000 }, now), false, '旧事件应被 withinMs 排除');
  assert.equal(inTimeWindow(now - 500, { withinMs: 1000 }, now), true, '新事件应保留');
  assert.equal(inTimeWindow(now - 500, { since: new Date(now - 1000).toISOString() }, now), true);
  assert.equal(inTimeWindow(now - 500, { since: new Date(now + 100000).toISOString() }, now), false, '未来 since 应排除');
  assert.equal(inTimeWindow(0, { withinMs: 1 }, now), true, '无时间戳不排除');
});

test('事件泵：事件带接收时间戳', async () => {
  const { createEventPump } = await import('../src/ego/runtime/event-pump.mjs');
  let sent = false;
  const page = {
    events: async () => {
      if (sent) return [];
      sent = true;
      return [{ method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'x' }] } }];
    },
  };
  const pump = createEventPump(page, { intervalMs: 10 });
  pump.start();
  await pump.flush();
  const events = pump.snapshot('console');
  await pump.stop();
  assert.equal(events.length, 1);
  assert.ok(events[0]._receivedAt > 0, '泵内事件应有接收时间');
});

test('截图选项：不向 ego 透传 timeout 等非法字段', async () => {
  const { screenshotOptions } = await import('../src/ego/runtime/executor.mjs');
  const opts = screenshotOptions({ path: 'x.png', fullPage: true, clip: { x: 1 }, timeout: 5000, foo: 1 });
  assert.deepEqual(opts, { path: 'x.png', fullPage: true, clip: { x: 1 } });
  assert.equal('timeout' in opts, false);
});

test('takeScreenshot：参数错误不污染记忆，真实超时才标记不可用', async () => {
  const { takeScreenshot } = await import('../src/ego/runtime/executor.mjs');
  const ctx1 = {};
  const page1 = {
    screenshot: async (opts) => {
      assert.equal('timeout' in opts, false, '不得透传 timeout');
      throw new Error('page.screenshot received unknown option: timeout');
    },
  };
  await assert.rejects(() => takeScreenshot(ctx1, page1, { timeout: 5000 }, 50));
  assert.notEqual(ctx1.screenshotUnavailable, true, 'unknown option 不是窗口不可见');

  const ctx2 = {};
  const page2 = { screenshot: () => new Promise(() => {}) };
  await assert.rejects(() => takeScreenshot(ctx2, page2, {}, 20), (e) => e.code === 'TIMEOUT');
  assert.equal(ctx2.screenshotUnavailable, true, '真实超时应记住不可用');
});

test('截图→视觉：截图返回有效 PNG 时比对链路可用', async () => {
  const { takeScreenshot } = await import('../src/ego/runtime/executor.mjs');
  const { encodePng, evaluateVisual } = await import('../src/core/visual.mjs');
  const png = encodePng({ width: 2, height: 2, channels: 3, data: Buffer.from(Array(12).fill(128)) });
  const ctx = {};
  const page = {
    screenshot: async (opts) => {
      assert.deepEqual(opts, {}, '不得带非法参数');
      return png;
    },
  };
  const actual = await takeScreenshot(ctx, page, { timeout: 5000 }, 1000);
  assert.ok(Buffer.isBuffer(actual));
  const result = evaluateVisual({ actual, baseline: png, update: false });
  assert.equal(result.status, 'passed');
});

test('事件泵：主帧导航清空旧 console，flush 不会在途直接返回', async () => {
  const { createEventPump } = await import('../src/ego/runtime/event-pump.mjs');
  let calls = 0;
  const page = {
    events: async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise((r) => setTimeout(r, 20));
        return [
          { method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'old' }] } },
          { method: 'Page.frameNavigated', params: { frame: { id: 'F1' } } },
        ];
      }
      if (calls === 2) {
        return [{ method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'new' }] } }];
      }
      return [];
    },
  };
  const pump = createEventPump(page, { intervalMs: 50 });
  pump.start();
  await pump.flush();
  assert.ok(calls >= 2, 'flush 应排在在途 drain 之后真正排空');
  const texts = pump.snapshot('console').map((e) => e.params.args[0].value);
  assert.deepEqual(texts, ['new'], '导航前的 console 应被清空');
  assert.equal(pump.navSeq(), 1);
  await pump.stop();
});

test('错误分类：CAPABILITY_UNAVAILABLE 不再落 UNKNOWN', () => {
  const r = classifyError(Object.assign(new Error('当前 ego 版本不支持 Browser.setPermission（CDP 面缺失）'), { code: 'CAPABILITY_UNAVAILABLE' }));
  assert.equal(r.category, 'CAPABILITY_UNAVAILABLE');
  assert.equal(r.retryable, false);
});
