/**
 * 端到端执行：把 StepIR 列表交给 ego 执行，收集结果。
 *
 * 流程：
 * 1. 建临时目录，写 input.json；
 * 2. 生成固定入口脚本（async IIFE，规避 CJS 顶层 await 报错）；
 * 3. spawn ego-browser，读 stderr 日志；
 * 4. 读 result.json（结果文件协议，规避 stdout 为空）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEntryScript, makeRunDir, runEgoScript, EgoSessionError } from './session.mjs';
import { evaluateVisual, readBaseline, writeBaseline } from '../core/visual.mjs';
import { resolveAttachments } from '../core/dataset.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXECUTOR_PATH = path.join(HERE, 'runtime', 'executor.mjs');

/**
 * 处理视觉断言的收尾：运行时只截图 + 写文件，像素比对在 Node 侧完成。
 * 修改 run 结果里对应步骤的 assertion 状态。
 */
function finalizeVisualAssertions(steps, runSteps) {
  const byId = new Map((runSteps ?? []).map((s) => [s.id, s]));
  for (const step of steps ?? []) {
    if (step.action !== 'assert' || step.assert?.kind !== 'visual') continue;
    const record = byId.get(step.id);
    const assertion = record?.assertion;
    if (!assertion || assertion.status !== 'compare') continue;
    try {
      const actual = fs.readFileSync(assertion.actualFile);
      const baseline = readBaseline(assertion.baselineFile);
      const result = evaluateVisual({
        actual,
        baseline,
        update: step.assert.update === true,
        maxDiffRatio: assertion.maxDiffRatio ?? 0,
        threshold: assertion.threshold ?? 0.1,
      });
      record.assertion = { ...assertion, ...result };
      if (result.status === 'created') {
        writeBaseline(assertion.baselineFile, actual);
      }
      if (result.diffImage) {
        const diffPath = assertion.actualFile.replace(/\.actual\.png$/, '.diff.png');
        fs.writeFileSync(diffPath, result.diffImage);
        record.assertion.diffFile = diffPath;
      }
      if (result.status === 'failed' || result.status === 'missing') {
        record.status = 'failed';
        record.error = { name: 'AssertionError', code: 'ASSERTION_MISMATCH', category: 'ASSERTION_MISMATCH', message: result.message };
        // 视觉失败也要有证据（截图 = 本次实际图；差异图用于报告）
        record.evidence = {
          ...(record.evidence ?? {}),
          screenshot: { path: assertion.actualFile },
          ...(record.assertion?.diffFile ? { diffFile: record.assertion.diffFile } : {}),
        };
      }
    } catch (error) {
      record.status = 'failed';
      record.error = { name: 'VisualError', code: error?.code ?? 'VISUAL_ERROR', category: 'ASSERTION_MISMATCH', message: String(error?.message ?? error) };
    }
  }
}

/**
 * @param {Array<object>} steps StepIR 列表
 * @param {{spaceName?:string, exe?:string, timeoutMs?:number, finish?:boolean, keepRunDir?:boolean,
 *   visualBaselineDir?:string, evidenceDir?:string, trace?:boolean, stepRetries?:number,
 *   filesDir?:string, signal?:AbortSignal}} [options]
 */
export async function executeSteps(inputSteps, options = {}) {
  // 附件数据集：把 {{附件:名}} 解析为绝对路径（缺文件直接报错）
  const steps = options.filesDir ? resolveAttachments(inputSteps, options.filesDir) : inputSteps;
  const runDir = makeRunDir();
  const inputPath = path.join(runDir, 'input.json');
  const outputPath = path.join(runDir, 'result.json');
  const evidenceDir = options.evidenceDir ? path.resolve(options.evidenceDir) : null;
  if (evidenceDir) fs.mkdirSync(evidenceDir, { recursive: true });
  const input = {
    spaceName: options.spaceName ?? `nl-ego-${Date.now()}`,
    steps,
    finish: options.finish !== false,
    options: {
      visualBaselineDir: path.resolve(options.visualBaselineDir ?? path.join(process.cwd(), '.visual-baselines')),
      ...(evidenceDir ? { evidenceDir } : {}),
      ...(options.trace ? { trace: true } : {}),
      ...(options.stepRetries !== undefined ? { stepRetries: options.stepRetries } : {}),
    },
  };
  fs.writeFileSync(inputPath, JSON.stringify(input, null, 2), 'utf8');

  const script = buildEntryScript({ modulePath: EXECUTOR_PATH, inputPath, outputPath });
  let run;
  try {
    run = await runEgoScript(script, { exe: options.exe, timeoutMs: options.timeoutMs, signal: options.signal });
  } finally {
    // runDir 在 finally 之后按需清理
  }

  let result = null;
  try {
    result = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  } catch {
    result = null;
  }

  if (!options.keepRunDir) {
    // 保留结果到返回值后再清理
    fs.rmSync(runDir, { recursive: true, force: true });
  }

  if (!result) {
    throw new EgoSessionError(
      `ego 执行未产出结果文件（exit=${run.exitCode}）`,
      { exitCode: run.exitCode, stderr: run.stderr.slice(-4000) },
    );
  }

  // 视觉断言：Node 侧比对
  finalizeVisualAssertions(steps, result.data?.steps);
  if (result.data) {
    result.data.failed = (result.data.steps ?? []).some((s) => s.status === 'failed');
  }

  return { ...result, exitCode: run.exitCode, stderr: run.stderr, runDir: options.keepRunDir ? runDir : null };
}
