#!/usr/bin/env node
/**
 * nl-ego-test CLI
 *
 * 命令：
 *   parse    <case.md>              解析 NL 用例，输出 JSON
 *   assets   <case.md>              列出用例可用的资产层级
 *   plan     <case.md> [--json]     解析 + 资产解析 + 语义展开，输出执行计划（不执行）
 *   validate <plan.json>            校验 StepIR（纯静态）
 *   run      <plan.json> [--keep]   执行 StepIR（真实 ego）
 *   suite    <suite.json> [--html <path>] [--json <path>] [--tag t] [--grep re] [--dry]
 *   serve    [--port 8788] [--root <workspace>] [--runs <dir>]   启动 HTTP 服务（方案 §3.1）
 *   assets refs <root> <name> [--kind semantics|datasets]   资产引用扫描
 *   workspace scan  <root>
 *   workspace apply <root> [--suite <path>]
 *   capabilities                    输出动作/断言能力矩阵
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseNlCase } from './parser/nl-case.mjs';
import { listAssets, AssetError } from './assets/resolver.mjs';
import { buildPlan } from './core/plan.mjs';
import { validateSteps, capabilitySummary } from './core/step-ir.mjs';
import { executeSteps } from './ego/execute.mjs';
import { runSuite, runSuiteParallel, filterByTags, filterByName } from './core/runner.mjs';
import { buildReport } from './core/report.mjs';
import { loadSuiteFile } from './core/suite.mjs';

function usage() {
  process.stderr.write(
    [
      '用法：',
      '  node src/cli.mjs parse    <case.md>',
      '  node src/cli.mjs assets   <case.md>',
      '  node src/cli.mjs assets refs <root> <name>',
      '  node src/cli.mjs plan     <case.md> [--json] [--root <workspace>]',
      '  node src/cli.mjs validate <plan.json>',
      '  node src/cli.mjs run      <plan.json> [--keep] [--record <out.json>] [--evidence <dir>] [--files <dir>] [--trace] [--retries N] [--continue] [--no-evidence-screenshot]',
      '  node src/cli.mjs suite    <suite.json> [--html <path>] [--json <path>] [--tag t] [--grep re] [--dry]',
      '  node src/cli.mjs serve    [--port 8788] [--root <workspace>] [--runs <dir>]',
      '  node src/cli.mjs assets refs <root> <name> [--kind semantics|datasets]',
      '  node src/cli.mjs workspace scan  <root>',
      '  node src/cli.mjs workspace apply <root> [--suite <path>]',
      '  node src/cli.mjs capabilities',
      '',
    ].join('\n'),
  );
}

function readUtf8(file) {
  return fs.readFileSync(path.resolve(file), 'utf8').replace(/^﻿/, '');
}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function cmdParse(file) {
  printJson(parseNlCase(readUtf8(file), { sourcePath: path.resolve(file) }));
}

function cmdAssets(file, rest = []) {
  const root = optionValue(rest, '--root');
  printJson(listAssets(file, root ? { workspaceRoot: root } : {}));
}

function cmdPlan(file, rest = []) {
  const json = rest.includes('--json');
  const root = optionValue(rest, '--root');
  const plan = buildPlan(file, readUtf8, root ? { workspaceRoot: root } : {});
  if (json) return printJson(plan);
  process.stdout.write(`用例：${plan.case.name}\n`);
  process.stdout.write(`地址：${plan.case.baseUrl ?? '（未声明）'}\n`);
  process.stdout.write(`步骤：${plan.case.steps}（展开后 ${plan.steps.length}）  预期：${plan.case.expectations}\n\n`);
  for (const s of plan.steps) {
    const tag = s.source === 'semantic' ? `[语义:${s.semantic}@${s.resolvedFrom}]` : '';
    process.stdout.write(`  L${s.nlLine} ${s.id} ${tag} ${s.intent}\n`);
  }
  if (plan.expectations.length > 0) {
    process.stdout.write('\n预期结果：\n');
    for (const e of plan.expectations) process.stdout.write(`  - ${e.text}\n`);
  }
  if (plan.warnings.length > 0) {
    process.stdout.write('\n告警：\n');
    for (const w of plan.warnings) process.stdout.write(`  ! ${w}\n`);
  }
}

function cmdValidate(file) {
  const plan = JSON.parse(readUtf8(file));
  const result = validateSteps(plan.steps ?? plan);
  printJson(result);
  if (!result.ok) process.exitCode = 1;
}

async function cmdRun(file, args) {
  const keep = args.includes('--keep');
  const plan = JSON.parse(readUtf8(file));
  const steps = plan.steps ?? plan;
  const evidenceDir = optionValue(args, '--evidence');
  const filesDir = optionValue(args, '--files');
  const trace = args.includes('--trace');
  const stepRetries = optionValue(args, '--retries');
  const recordPath = optionValue(args, '--record');
  const continueOnFailure = args.includes('--continue');
  const noEvidenceScreenshot = args.includes('--no-evidence-screenshot');
  const result = await executeSteps(steps, {
    spaceName: plan.spaceName ?? `nl-ego-${path.basename(file, '.json')}`,
    keepRunDir: keep,
    ...(evidenceDir ? { evidenceDir } : {}),
    ...(filesDir ? { filesDir } : {}),
    ...(trace ? { trace } : {}),
    ...(stepRetries !== undefined ? { stepRetries: Number(stepRetries) } : {}),
    ...(continueOnFailure ? { stopOnFailure: false } : {}),
    ...(noEvidenceScreenshot ? { evidenceScreenshot: false } : {}),
  });
  if (recordPath) {
    // 录制（P2-2 框架侧）：把本次执行的 StepIR 固化为可重放计划
    const recorded = {
      version: 'nl-ego-plan/1',
      name: plan.name ?? path.basename(file, '.json'),
      spaceName: plan.spaceName ?? null,
      recordedAt: new Date().toISOString(),
      steps,
    };
    const target = path.resolve(recordPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(recorded, null, 2), 'utf8');
    process.stdout.write(`录制计划已写入：${target}\n`);
  }
  printJson(result);
  // 软断言失败默认也让 CLI 退出码为 1（与 suite/文档的严格语义一致）
  if (result.data?.failed || result.data?.softFailed) process.exitCode = 1;
}

async function cmdServe(args) {
  const { createFrameworkServer } = await import('./server/http.mjs');
  const port = Number(optionValue(args, '--port') ?? 8788);
  const root = optionValue(args, '--root') ?? process.cwd();
  const runs = optionValue(args, '--runs');
  const app = createFrameworkServer({ workspaceRoot: root, runsRoot: runs, port });
  const info = await app.listen();
  process.stdout.write(`nl-ego-test 服务已启动：${info.url}\n`);
  process.stdout.write(`  工作区：${root}\n`);
  process.stdout.write(`  健康检查：${info.url}/api/health\n`);
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function cmdWorkspace(sub, args) {
  const { scanWorkspace, applyWorkspace } = await import('./core/workspace.mjs');
  if (sub === 'scan') {
    if (!args[0]) { usage(); process.exit(2); }
    printJson(scanWorkspace(args[0]));
    return;
  }
  if (sub === 'apply') {
    if (!args[0]) { usage(); process.exit(2); }
    const suitePath = optionValue(args, '--suite');
    const result = applyWorkspace(args[0], suitePath ? { suitePath } : {});
    printJson({ path: result.path, changed: result.changed, tests: result.suite.tests.length, skipped: result.skipped });
    return;
  }
  usage();
  process.exit(2);
}

/** 取 --flag value 形式的参数 */
function optionValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

/** 收集 --flag value 的所有出现 */
function optionValues(args, flag) {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && args[i + 1] !== undefined) values.push(args[i + 1]);
  }
  return values;
}

async function cmdSuite(file, args) {
  const suite = loadSuiteFile(file, buildPlan);
  let tests = suite.tests;

  const tags = optionValues(args, '--tag');
  if (tags.length > 0) tests = filterByTags(tests, tags);
  const grep = optionValue(args, '--grep');
  if (grep) tests = filterByName(tests, grep);

  if (args.includes('--dry')) {
    printJson({
      name: suite.name,
      tests: tests.map((t) => ({
        name: t.name,
        steps: t.steps.length,
        dataset: t.dataset ? { kind: t.dataset.kind, rows: t.dataset.rows?.length ?? 0 } : null,
        tags: t.options?.tags ?? [],
      })),
    });
    return;
  }
  if (tests.length === 0) {
    process.stderr.write('筛选后没有可执行的测试\n');
    process.exitCode = 2;
    return;
  }

  const concurrency = Number(optionValue(args, '--concurrency') ?? 1);
  const result = concurrency > 1
    ? await runSuiteParallel({ name: suite.name, tests }, executeSteps, { concurrency })
    : await runSuite({ name: suite.name, tests }, executeSteps);
  const report = buildReport(result);

  const htmlPath = optionValue(args, '--html');
  const jsonPath = optionValue(args, '--json');
  if (htmlPath) {
    fs.mkdirSync(path.dirname(path.resolve(htmlPath)), { recursive: true });
    fs.writeFileSync(path.resolve(htmlPath), report.html, 'utf8');
  }
  if (jsonPath) {
    fs.mkdirSync(path.dirname(path.resolve(jsonPath)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonPath), report.json, 'utf8');
  }
  process.stdout.write(report.summary + '\n');
  if (htmlPath) process.stdout.write(`HTML 报告：${path.resolve(htmlPath)}\n`);
  if (jsonPath) process.stdout.write(`JSON 结果：${path.resolve(jsonPath)}\n`);
  if (result.status !== 'passed') process.exitCode = 1;
}

const [command, file, ...rest] = process.argv.slice(2);
if (!command) {
  usage();
  process.exit(2);
}

try {
  if (command === 'parse') cmdParse(file);
  else if (command === 'assets') {
    if (file === 'refs') {
      const root = rest[0];
      const name = rest[1];
      if (!root || !name) { usage(); process.exit(2); }
      const kindArg = optionValue(rest, '--kind') ?? 'semantics';
      const { findAssetReferences } = await import('./assets/scan.mjs');
      printJson(findAssetReferences(root, name, kindArg));
    } else {
      cmdAssets(file, rest);
    }
  }
  else if (command === 'plan') cmdPlan(file, rest);
  else if (command === 'validate') cmdValidate(file);
  else if (command === 'run') await cmdRun(file, rest);
  else if (command === 'suite') await cmdSuite(file, rest);
  else if (command === 'serve') await cmdServe([file, ...rest].filter((x) => x !== undefined));
  else if (command === 'workspace') await cmdWorkspace(file, rest);
  else if (command === 'capabilities') printJson(capabilitySummary());
  else {
    usage();
    process.exit(2);
  }
} catch (error) {
  // 已知的框架错误：只打印 code + 消息（+ 详情），不打印堆栈
  const KNOWN = new Set([
    'AssetError', 'SuiteLoadError', 'DatasetError', 'StepIrError',
    'VisualError', 'EgoSessionError',
  ]);
  const code = error?.code;
  if (error instanceof AssetError || KNOWN.has(error?.name) || typeof code === 'string') {
    process.stderr.write(code ? `[${code}] ${error.message}\n` : `${error.message}\n`);
    if (error.details && Object.keys(error.details).length > 0) {
      process.stderr.write(JSON.stringify(error.details, null, 2) + '\n');
    }
  } else {
    process.stderr.write(String(error?.stack ?? error) + '\n');
  }
  process.exit(1);
}
