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
import { applySecrets, collectSecrets, collectSecretNames, redactSecrets, redactDirectory, redactFile } from '../core/secrets.mjs';

const FIXTURES_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures');
const SITE_BASE = process.env.NL_TEST_BASE ?? `http://127.0.0.1:${process.env.NL_TEST_PORT ?? 4183}`;

/** 把 $FIXTURES / $SITE_BASE 占位符替换为实际值（他人 clone / CI 动态端口可直接跑） */
function resolveFixtureTokens(steps) {
  const visit = (node) => {
    if (typeof node === 'string') {
      return node.split('$FIXTURES').join(FIXTURES_ROOT).split('$SITE_BASE').join(SITE_BASE);
    }
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    }
    return node;
  };
  return visit(steps);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXECUTOR_PATH = path.join(HERE, 'runtime', 'executor.mjs');

/** 数据集变量必须全部替换；残留 {{...}} 说明列缺失，不能带进浏览器静默执行 */
function assertNoUnresolvedVariables(steps) {
  const found = new Set();
  const visit = (node) => {
    if (typeof node === 'string') {
      for (const m of node.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) found.add(m[1]);
    } else if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object') Object.values(node).forEach(visit);
  };
  visit(steps);
  if (found.size > 0) {
    const err = new Error(`存在未解析的变量：${[...found].join(', ')}（检查数据集列是否缺失）`);
    err.code = 'UNRESOLVED_VARIABLE';
    throw err;
  }
}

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
    if (!assertion) continue;
    try {
      const actual = fs.readFileSync(assertion.actualFile);
      // 运行时报告「基线不存在」：未 update 必须判失败（不能静默通过）
      if (assertion.status === 'missing') {
        if (step.assert.update === true) {
          writeBaseline(assertion.baselineFile, actual);
          record.assertion = { ...assertion, status: 'created', message: '基线已创建' };
        } else {
          record.status = 'failed';
          record.error = {
            name: 'AssertionError', code: 'ASSERTION_MISMATCH', category: 'ASSERTION_MISMATCH',
            message: '视觉基线不存在（可用 update:true 创建）',
          };
          record.evidence = { ...(record.evidence ?? {}), screenshot: { path: assertion.actualFile } };
        }
        continue;
      }
      if (assertion.status !== 'compare') continue;
      const baseline = readBaseline(assertion.baselineFile);
      const result = evaluateVisual({
        actual,
        baseline,
        update: step.assert.update === true,
        maxDiffRatio: assertion.maxDiffRatio ?? 0,
        threshold: assertion.threshold ?? 0.1,
      });
      record.assertion = { ...assertion, ...result };
      if (result.status === 'created' || result.status === 'updated') {
        writeBaseline(assertion.baselineFile, actual);
      }
      if (result.diffImage) {
        const diffPath = assertion.actualFile.replace(/\.actual\.png$/, '.diff.png');
        fs.writeFileSync(diffPath, result.diffImage);
        record.assertion.diffFile = diffPath;
      }
      if (result.status === 'failed') {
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
 *   filesDir?:string, signal?:AbortSignal, secrets?:Record<string,string>, secretsFile?:string,
 *   takeover?:boolean, resume?:boolean, claim?:boolean, keepPages?:string[], history?:Array<{id:string,status:string}>,
 *   pageAliases?:Record<string,string>, stopOnFailure?:boolean, evidenceScreenshot?:boolean,
 *   strictSoft?:boolean, trace?:boolean}} [options]
 */
/**
 * 构造执行器输入（纯函数，便于单测校验字段是否透传）。
 */
export function buildExecutorInput(inputSteps, options = {}) {
  const withFixtures = resolveFixtureTokens(inputSteps);
  const withFiles = options.filesDir ? resolveAttachments(withFixtures, options.filesDir) : withFixtures;
  // 凭据引用：{{secret:NAME}} 在执行前替换；未提供的密钥保留原样，由 assertNoUnresolvedVariables 报错
  const secrets = collectSecrets(options.secrets ?? {}, { file: options.secretsFile });
  const applied = applySecrets(withFiles, secrets);
  const steps = applied.value;
  if (applied.missing.length > 0) {
    const err = new Error(`存在未解析的密钥引用：${applied.missing.join(', ')}（检查 NL_EGO_SECRET_* 或密钥文件）`);
    err.code = 'UNRESOLVED_SECRET';
    err.httpStatus = 422;
    throw err;
  }
  assertNoUnresolvedVariables(steps);
  const evidenceDir = options.evidenceDir ? path.resolve(options.evidenceDir) : null;
  return {
    spaceName: options.spaceName ?? `nl-ego-${Date.now()}`,
    steps,
    finish: options.finish !== false,
    // 人工接管后收回控制权（ego 原生 takeOverTaskSpace）
    ...(options.takeover ? { takeover: true } : {}),
    // 恢复既有 Space（按 ownership 选择 taskSpace/takeOverTaskSpace/claimTaskSpace，不新建）
    ...(options.resume ? { resume: true } : {}),
    // 显式 claim（finish({keep}) 后继续；配合 keepPages）
    ...(options.claim ? { claim: true } : {}),
    // finish 时保留的标签页（ego 原生 finish({keep})）
    ...(options.keepPages && options.keepPages.length > 0 ? { keepPages: options.keepPages } : {}),
    // 失败即停 / 失败继续：必须透传，否则执行器恒按 true 处理
    stopOnFailure: options.stopOnFailure !== false,
    // 页面别名（alias → ego label）：HTTP 会话跨批次恢复用
    ...(options.pageAliases && Object.keys(options.pageAliases).length > 0 ? { pageAliases: options.pageAliases } : {}),
    // 跨批次依赖：历史步骤状态（id/status），供 dependsOn 判定
    ...(Array.isArray(options.history) && options.history.length > 0 ? { history: options.history } : {}),
    // 已解析的密钥名（只传名字，不传值；用于报告侧说明"含凭据"）
    ...(collectSecretNames(withFiles).length > 0 ? { secretNames: collectSecretNames(withFiles) } : {}),
    options: {
      visualBaselineDir: path.resolve(options.visualBaselineDir ?? path.join(process.cwd(), '.visual-baselines')),
      ...(evidenceDir ? { evidenceDir } : {}),
      ...(options.trace ? { trace: true } : {}),
      ...(options.stepRetries !== undefined ? { stepRetries: options.stepRetries } : {}),
      ...(options.strictSoft === false ? { strictSoft: false } : {}),
      ...(options.evidenceScreenshot === false ? { evidenceScreenshot: false } : {}),
    },
  };
}

export async function executeSteps(inputSteps, options = {}) {
  const input = buildExecutorInput(inputSteps, options);
  const steps = input.steps;
  const evidenceDir = input.options.evidenceDir ?? null;
  const secrets = collectSecrets(options.secrets ?? {}, { file: options.secretsFile });
  const hasSecrets = Object.keys(secrets).length > 0;
  const runDir = makeRunDir();
  const inputPath = path.join(runDir, 'input.json');
  const outputPath = path.join(runDir, 'result.json');
  try {
    if (evidenceDir) fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(inputPath, JSON.stringify(input, null, 2), 'utf8');

    const script = buildEntryScript({ modulePath: EXECUTOR_PATH, inputPath, outputPath });
    const run = await runEgoScript(script, { exe: options.exe, timeoutMs: options.timeoutMs, signal: options.signal });

    let result = null;
    try {
      result = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    } catch {
      result = null;
    }

    // 证据文件在 ego 进程内落盘（早于 Node 侧脱敏）：先统一脱敏证据目录，再返回
    if (hasSecrets && evidenceDir) redactDirectory(evidenceDir, secrets);

    if (!result) {
      const stderr = hasSecrets ? redactSecrets(run.stderr, secrets) : run.stderr;
      throw new EgoSessionError(
        `ego 执行未产出结果文件（exit=${run.exitCode}）`,
        { exitCode: run.exitCode, stderr: stderr.slice(-4000) },
      );
    }

    // 执行器顶层错误（taskSpace/adopt/参数等）：必须抛出，不能被上层当作成功
    if (result.ok === false) {
      const info = result.error ?? {};
      const err = new EgoSessionError(
        hasSecrets ? redactSecrets(String(info.message ?? 'ego 执行失败'), secrets) : String(info.message ?? 'ego 执行失败'),
        { code: info.code ?? 'EGO_SCRIPT_ERROR', details: info },
      );
      err.code = info.code ?? 'EGO_SCRIPT_ERROR';
      // 恢复/接管类错误给出明确 HTTP 语义（不伪装成 500 内部错误）
      if (err.code === 'EGO_SPACE_NOT_FOUND') err.httpStatus = 409;
      else if (err.code === 'CAPABILITY_UNAVAILABLE') err.httpStatus = 501;
      else if (err.code === 'EGO_TASK_SPACE_NAME_IN_USE') err.httpStatus = 409;
      else if (err.code === 'HUMAN_CONTROL' || /EGO_TASK_SPACE_USER_IN_CONTROL/.test(String(err.message ?? ''))) {
        err.code = 'HUMAN_CONTROL';
        err.httpStatus = 409;
      }
      throw err;
    }

    // 视觉断言：Node 侧比对
    finalizeVisualAssertions(steps, result.data?.steps);
    if (result.data) {
      result.data.failed = (result.data.steps ?? []).some((s) => s.status === 'failed' || s.status === 'blocked');
      result.data.blockedCount = (result.data.steps ?? []).filter((s) => s.status === 'blocked').length;
    }
    // 产物脱敏：把已解析的密钥值回填为 {{secret:NAME}}（结果里可能含填过的密码/回显）
    if (hasSecrets) {
      if (result.data) result.data = redactSecrets(result.data, secrets);
      if (result.error) result.error = redactSecrets(result.error, secrets);
    }
    const stderr = hasSecrets ? redactSecrets(run.stderr, secrets) : run.stderr;

    return { ...result, exitCode: run.exitCode, stderr, runDir: options.keepRunDir ? runDir : null };
  } catch (error) {
    if (hasSecrets) {
      if (evidenceDir) redactDirectory(evidenceDir, secrets);
      if (error && typeof error === 'object') {
        if (typeof error.message === 'string') error.message = redactSecrets(error.message, secrets);
        if (typeof error.stderr === 'string') error.stderr = redactSecrets(error.stderr, secrets);
        if (error.details && typeof error.details.stderr === 'string') {
          error.details.stderr = redactSecrets(error.details.stderr, secrets);
        }
      }
    }
    if (options.keepRunDir && error && typeof error === 'object') {
      // 保留目录时把路径带回给调用方，避免无人引用的残留
      error.details = { ...(error.details ?? {}), runDir };
    }
    throw error;
  } finally {
    if (options.keepRunDir) {
      // 所有退出路径（成功/顶层失败/超时/取消）都必须先脱敏再保留临时目录
      if (hasSecrets) {
        redactFile(inputPath, secrets);
        redactFile(outputPath, secrets);
      }
    } else {
      // 超时/取消/异常也必须清理临时目录（P2-1）
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }
}
