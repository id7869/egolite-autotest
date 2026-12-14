import test from 'node:test';
import assert from 'node:assert/strict';

import { decodePng, encodePng, comparePng, evaluateVisual, VisualError } from '../src/core/visual.mjs';
import { runSuiteParallel } from '../src/core/runner.mjs';
import { validateStep } from '../src/core/step-ir.mjs';

/** 生成纯色 RGBA 图 */
function solidPng(width, height, [r, g, b, a = 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return encodePng({ width, height, channels: 4, data });
}

test('PNG 编解码往返', () => {
  const png = solidPng(4, 3, [10, 20, 30, 255]);
  const decoded = decodePng(png);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 3);
  assert.equal(decoded.channels, 4);
  assert.deepEqual([...decoded.data.subarray(0, 4)], [10, 20, 30, 255]);
});

test('PNG 解码：非 PNG 报错', () => {
  assert.throws(() => decodePng(Buffer.from('not a png')), (e) => e instanceof VisualError && e.code === 'PNG_INVALID');
});

test('视觉比对：完全相同', () => {
  const png = solidPng(8, 8, [100, 100, 100]);
  const r = comparePng(png, png);
  assert.equal(r.diffPixels, 0);
  assert.equal(r.diffRatio, 0);
  assert.equal(r.diffImage, null);
});

test('视觉比对：全部不同', () => {
  const a = solidPng(8, 8, [0, 0, 0]);
  const b = solidPng(8, 8, [255, 255, 255]);
  const r = comparePng(a, b);
  assert.equal(r.diffPixels, 64);
  assert.equal(r.diffRatio, 1);
  assert.ok(r.diffImage);
});

test('视觉比对：尺寸不同报错', () => {
  const a = solidPng(4, 4, [0, 0, 0]);
  const b = solidPng(5, 4, [0, 0, 0]);
  assert.throws(() => comparePng(a, b), (e) => e.code === 'VISUAL_SIZE_MISMATCH');
});

test('视觉比对：threshold 生效', () => {
  const a = solidPng(4, 4, [100, 100, 100]);
  const b = solidPng(4, 4, [110, 110, 110]); // 差 10/255 ≈ 0.039
  assert.equal(comparePng(a, b, { threshold: 0.1 }).diffPixels, 0, '容差 0.1 应忽略');
  assert.equal(comparePng(a, b, { threshold: 0.01 }).diffPixels, 16, '容差 0.01 应检出');
});

test('视觉判定：基线缺失 / 创建 / 通过 / 失败', () => {
  const png = solidPng(4, 4, [50, 50, 50]);
  assert.equal(evaluateVisual({ actual: png, baseline: null }).status, 'missing');
  assert.equal(evaluateVisual({ actual: png, baseline: null, update: true }).status, 'created');
  assert.equal(evaluateVisual({ actual: png, baseline: png, maxDiffRatio: 0 }).status, 'passed');

  const other = solidPng(4, 4, [200, 200, 200]);
  const failed = evaluateVisual({ actual: other, baseline: png, maxDiffRatio: 0 });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.diffRatio, 1);
});

test('并行执行：结果顺序与串行一致', async () => {
  const runner = async (steps, options) => ({
    data: { steps: [{ id: 'x', action: 'reload', status: 'passed', durationMs: 1 }], failed: false, spaceName: options.spaceName },
  });
  const suite = {
    name: 'p',
    tests: Array.from({ length: 5 }, (_, i) => ({ name: `t${i}`, steps: [{ id: 's1', action: 'reload' }] })),
  };
  const r = await runSuiteParallel(suite, runner, { concurrency: 3 });
  assert.equal(r.stats.tests, 5);
  assert.equal(r.stats.passed, 5);
  assert.equal(r.stats.concurrency, 3);
  assert.deepEqual(r.results.map((x) => x.name), ['t0', 't1', 't2', 't3', 't4']);
});

test('并行执行：失败被正确汇总', async () => {
  let n = 0;
  const runner = async () => {
    const fail = n++ === 2;
    return { data: { steps: [{ id: 'x', action: 'reload', status: fail ? 'failed' : 'passed', error: fail ? { category: 'TIMEOUT' } : undefined }], failed: fail } };
  };
  const suite = { name: 'p', tests: Array.from({ length: 4 }, (_, i) => ({ name: `t${i}`, steps: [{ id: 's1', action: 'reload' }] })) };
  const r = await runSuiteParallel(suite, runner, { concurrency: 4 });
  assert.equal(r.status, 'failed');
  assert.equal(r.stats.failed, 1);
  assert.equal(r.stats.passed, 3);
});

test('soft 断言：校验字段类型', () => {
  const ok = validateStep({ id: 's1', action: 'assert', soft: true, target: { by: 'css', selector: 'h1' }, assert: { kind: 'text', expected: 'x' } });
  assert.equal(ok.ok, true);
  const bad = validateStep({ id: 's1', action: 'assert', soft: 'yes', target: { by: 'css', selector: 'h1' }, assert: { kind: 'text', expected: 'x' } });
  assert.equal(bad.ok, false);
});

test('visual 断言：必须提供 name', () => {
  const bad = validateStep({ id: 's1', action: 'assert', assert: { kind: 'visual' } });
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((i) => i.code === 'ASSERT_FIELD_REQUIRED' && i.path === 'assert.name'));
  const ok = validateStep({ id: 's1', action: 'assert', assert: { kind: 'visual', name: 'home' } });
  assert.equal(ok.ok, true);
});

import fsx from 'node:fs';
import osx from 'node:os';
import pathx from 'node:path';
import { renderHtmlReport } from '../src/core/report.mjs';

test('报告：内嵌失败截图 data URI', () => {
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'nl-ego-report-'));
  const png = pathx.join(dir, 'shot.png');
  fsx.writeFileSync(png, solidPng(4, 4, [10, 20, 30]));
  const result = {
    name: 'r', status: 'failed', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    stats: { tests: 1, passed: 0, failed: 1, errored: 0, rows: 1, rowPassed: 0, rowFailed: 1, flaky: 0, durationMs: 10 },
    results: [{
      name: 't', status: 'failed', stats: { rows: 1, passed: 0, failed: 1, flaky: 0, durationMs: 10 },
      rows: [{ rowIndex: null, status: 'failed', attempts: 1, steps: [{
        id: 's1', action: 'click', status: 'failed', durationMs: 5, intent: 'x',
        error: { category: 'LOCATOR_NOT_FOUND', message: 'm' },
        evidence: { url: 'http://x', title: 't', screenshot: { path: png } },
      }] }],
    }],
  };
  const html = renderHtmlReport(result);
  try {
    assert.ok(html.includes('data:image/png;base64,'), '截图应内嵌为 data URI');
    assert.ok(html.includes('失败截图'));
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test('报告：证据文件绝对路径被脱敏为文件名', () => {
  const result = {
    name: 'r', status: 'failed', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    stats: { tests: 1, passed: 0, failed: 1, errored: 0, rows: 1, rowPassed: 0, rowFailed: 1, flaky: 0, durationMs: 5 },
    results: [{
      name: 't', status: 'failed', stats: { rows: 1, passed: 0, failed: 1, flaky: 0, durationMs: 5 },
      rows: [{ rowIndex: null, status: 'failed', attempts: 1, steps: [{
        id: 's1', action: 'click', status: 'failed', durationMs: 1, intent: 'x',
        error: { category: 'LOCATOR_NOT_FOUND', message: 'm' },
        evidence: { url: 'http://x', title: 't', files: { snapshot: 'C:/Users/alice/runs/s1/evidence/snapshot-s1.yml' } },
      }] }],
    }],
  };
  const html = renderHtmlReport(result);
  assert.ok(html.includes('snapshot-s1.yml'), '应保留文件名');
  assert.ok(!html.includes('C:/Users/alice'), '不得泄露绝对路径');
});

test('控制台摘要：软失败在前时仍优先报硬失败', async () => {
  const { renderConsoleSummary } = await import('../src/core/report.mjs');
  const result = {
    name: 'r', status: 'failed', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    stats: { tests: 1, passed: 0, failed: 1, errored: 0, rows: 1, rowPassed: 0, rowFailed: 1, flaky: 0, durationMs: 5 },
    results: [{
      name: 't', status: 'failed', stats: { rows: 1, passed: 0, failed: 1, flaky: 0, durationMs: 5 },
      rows: [{ rowIndex: null, status: 'failed', attempts: 1, steps: [
        { id: 'soft1', action: 'assert', status: 'soft-failed', error: { category: 'ASSERTION_MISMATCH', message: 'soft' } },
        { id: 'hard1', action: 'click', status: 'failed', error: { category: 'LOCATOR_NOT_FOUND', message: 'hard' } },
      ] }],
    }],
  };
  const text = renderConsoleSummary(result);
  assert.ok(text.includes('hard1'), '应报硬失败步骤');
  assert.ok(!text.includes('soft1'), '不应把软失败当根因');
});
