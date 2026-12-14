/**
 * 测试编排（框架通用能力）：套件 / 钩子 / 重试 / 数据驱动 / 结果汇总。
 *
 * 设计原则：
 * - 纯编排层，不触浏览器；执行通过注入的 runner（默认 executeSteps）；
 * - 与前端无关：编排的是「步骤组」，不关心具体页面；
 * - 单测可注入假 runner 跑全流程。
 */

import { expandByDataset, applyRow } from './dataset.mjs';

export const SUITE_STATUSES = ['passed', 'failed', 'cancelled', 'error'];

export class SuiteError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SuiteError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * 执行一个测试（= 一组步骤 + 可选数据集）。
 *
 * @param {object} test
 * @param {string} test.name
 * @param {Array} test.steps
 * @param {object} [test.dataset]  来自 core/dataset 的解析结果
 * @param {object} [test.options]  { retries, stopOnFailure, timeoutMs, tags }
 * @param {Function} runner  async (steps, options) => { data: { steps, failed } }
 * @param {object} [hooks] { beforeEach, afterEach }
 */
export async function runTest(test, runner, hooks = {}) {
  const options = test.options ?? {};
  const retries = Math.max(0, Number(options.retries ?? 0));
  const units = expandByDataset(test.steps, test.dataset);

  const rows = [];
  let testFailed = false;

  for (const unit of units) {
    let attempt = 0;
    let lastResult = null;
    let passed = false;

    while (attempt <= retries && !passed) {
      const rowLabel = unit.rowIndex === null ? '' : `[row:${unit.rowIndex}]`;
      const spaceName = `${sanitize(test.name)}${rowLabel}${attempt > 0 ? `-r${attempt}` : ''}`;
      try {
        if (hooks.beforeEach) await hooks.beforeEach({ test, unit, attempt });
        const result = await runner(unit.steps, {
          spaceName,
          stopOnFailure: options.stopOnFailure !== false,
          timeoutMs: options.timeoutMs,
          ...(options.filesDir ? { filesDir: options.filesDir } : {}),
          ...(options.evidenceDir ? { evidenceDir: options.evidenceDir } : {}),
          ...(options.trace ? { trace: true } : {}),
          ...(options.pageAliases ? { pageAliases: options.pageAliases } : {}),
        });
        lastResult = result;
        // 软断言失败：默认让用例判失败（strictSoft:false 可放宽为仅记录）
        const softFailed = Boolean(result?.data?.softFailed);
        passed = !result?.data?.failed && !(softFailed && options.strictSoft !== false);
        if (hooks.afterEach) await hooks.afterEach({ test, unit, attempt, result });
      } catch (error) {
        lastResult = { error: { message: String(error?.message ?? error), code: error?.code } };
        passed = false;
        if (hooks.afterEach) {
          await hooks.afterEach({ test, unit, attempt, error }).catch(() => undefined);
        }
      }
      attempt += 1;
    }

    if (!passed) testFailed = true;
    const softIds = lastResult?.data?.softFailures ?? [];
    rows.push({
      rowIndex: unit.rowIndex,
      row: unit.row,
      status: passed ? 'passed' : 'failed',
      attempts: attempt,
      flaky: passed && attempt > 1,
      steps: lastResult?.data?.steps ?? [],
      ...(softIds.length > 0 ? { softFailures: softIds } : {}),
      error: passed ? null : lastResult?.error ?? summarizeFailure(lastResult) ?? (softIds.length ? { category: 'SOFT_ASSERTION', message: `软断言失败：${softIds.join(', ')}` } : null),
    });

    if (testFailed && options.stopOnFailure === true) break;
  }

  return {
    name: test.name,
    tags: options.tags ?? [],
    status: testFailed ? 'failed' : 'passed',
    rows,
    stats: {
      rows: rows.length,
      passed: rows.filter((r) => r.status === 'passed').length,
      failed: rows.filter((r) => r.status === 'failed').length,
      flaky: rows.filter((r) => r.flaky).length,
      durationMs: rows.reduce((sum, r) => sum + sumStepDuration(r.steps), 0),
    },
  };
}

/**
 * 执行套件。
 *
 * @param {object} suite { name, tests: [{name, steps, dataset, options}] }
 * @param {Function} runner
 * @param {object} [hooks] { beforeAll, afterAll, beforeEach, afterEach }
 */
export async function runSuite(suite, runner, hooks = {}) {
  if (!suite || !Array.isArray(suite.tests)) throw new SuiteError('SUITE_INVALID', '套件必须包含 tests 数组');
  // 套件文件可声明 hooks（beforeAll/beforeEach/afterEach/afterAll）
  hooks = { ...(suite.hooks ?? {}), ...hooks };

  const startedAt = Date.now();
  if (hooks.beforeAll) await hooks.beforeAll({ suite });

  const results = [];
  for (const test of suite.tests) {
    // 套件级钩子包住单个测试
    const wrappedHooks = {
      beforeEach: async (ctx) => {
        if (hooks.beforeEach) await hooks.beforeEach(ctx);
      },
      afterEach: async (ctx) => {
        if (hooks.afterEach) await hooks.afterEach(ctx);
      },
    };
    try {
      results.push(await runTest(test, runner, wrappedHooks));
    } catch (error) {
      results.push({
        name: test.name,
        status: 'error',
        rows: [],
        error: { message: String(error?.message ?? error), code: error?.code },
        stats: { rows: 0, passed: 0, failed: 0, flaky: 0, durationMs: 0 },
      });
    }
  }

  if (hooks.afterAll) await hooks.afterAll({ suite, results });

  const stats = {
    tests: results.length,
    passed: results.filter((r) => r.status === 'passed').length,
    failed: results.filter((r) => r.status === 'failed').length,
    errored: results.filter((r) => r.status === 'error').length,
    rows: results.reduce((sum, r) => sum + r.stats.rows, 0),
    rowPassed: results.reduce((sum, r) => sum + r.stats.passed, 0),
    rowFailed: results.reduce((sum, r) => sum + r.stats.failed, 0),
    flaky: results.reduce((sum, r) => sum + r.stats.flaky, 0),
    durationMs: Date.now() - startedAt,
  };

  return {
    name: suite.name ?? 'suite',
    status: stats.failed === 0 && stats.errored === 0 ? 'passed' : 'failed',
    results,
    stats,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
  };
}

function sumStepDuration(steps) {
  return (steps ?? []).reduce((sum, step) => sum + (step.durationMs ?? 0), 0);
}

function summarizeFailure(result) {
  const failedStep = (result?.data?.steps ?? []).find((s) => s.status !== 'passed');
  if (!failedStep) return null;
  return { stepId: failedStep.id, action: failedStep.action, ...failedStep.error };
}

function sanitize(name) {
  return String(name).replace(/[^\w一-龥-]+/g, '-').slice(0, 40) || 'test';
}

/** 按标签筛选测试 */
export function filterByTags(tests, tags) {
  if (!tags || tags.length === 0) return tests;
  return tests.filter((test) => {
    const own = test.options?.tags ?? [];
    return tags.some((tag) => own.includes(tag));
  });
}

/** 按名称筛选测试（子串匹配） */
export function filterByName(tests, pattern) {
  if (!pattern) return tests;
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  return tests.filter((test) => re.test(test.name));
}

/**
 * 并行执行套件（多进程）。
 *
 * 原理：ego 支持多进程并行（每个进程独立 Space），因此并发单位是「测试」而非「步骤」。
 * 每个测试仍按 runTest 串行执行其步骤（同一 Space 内步骤必须有序）。
 *
 * @param {object} suite
 * @param {Function} runner
 * @param {{concurrency?:number, hooks?:object}} [options]
 */
export async function runSuiteParallel(suite, runner, options = {}) {
  if (!suite || !Array.isArray(suite.tests)) throw new SuiteError('SUITE_INVALID', '套件必须包含 tests 数组');
  const concurrency = Math.max(1, Math.min(Number(options.concurrency ?? 2), suite.tests.length || 1));
  const hooks = options.hooks ?? {};
  const startedAt = Date.now();

  if (hooks.beforeAll) await hooks.beforeAll({ suite });

  const results = new Array(suite.tests.length);
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= suite.tests.length) return;
      const test = suite.tests[index];
      try {
        results[index] = await runTest(test, runner, {
          beforeEach: hooks.beforeEach,
          afterEach: hooks.afterEach,
        });
      } catch (error) {
        results[index] = {
          name: test.name,
          status: 'error',
          rows: [],
          error: { message: String(error?.message ?? error), code: error?.code },
          stats: { rows: 0, passed: 0, failed: 0, flaky: 0, durationMs: 0 },
        };
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (hooks.afterAll) await hooks.afterAll({ suite, results });

  const stats = {
    tests: results.length,
    passed: results.filter((r) => r?.status === 'passed').length,
    failed: results.filter((r) => r?.status === 'failed').length,
    errored: results.filter((r) => r?.status === 'error').length,
    rows: results.reduce((sum, r) => sum + (r?.stats?.rows ?? 0), 0),
    rowPassed: results.reduce((sum, r) => sum + (r?.stats?.passed ?? 0), 0),
    rowFailed: results.reduce((sum, r) => sum + (r?.stats?.failed ?? 0), 0),
    flaky: results.reduce((sum, r) => sum + (r?.stats?.flaky ?? 0), 0),
    durationMs: Date.now() - startedAt,
    concurrency,
  };

  return {
    name: suite.name ?? 'suite',
    status: stats.failed === 0 && stats.errored === 0 ? 'passed' : 'failed',
    results,
    stats,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
  };
}
