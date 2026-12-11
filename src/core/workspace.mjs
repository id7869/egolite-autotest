/**
 * 用例集目录同步（方案 P1-6：目录即源，幂等）。
 *
 * 目录约定（与资产层级一致）：
 *   <root>/业务中台/.../测试用例/*.md        NL 用例
 *   <root>/.../业务语义/*.semantic.md        业务语义
 *   <root>/.../数据集/*                      数据集（CSV/JSON/附件）
 *   <root>/.../测试用例/<name>.plan.json     已落地的 StepIR 计划（promote 产物）
 *
 * 同步语义：
 * - scan：只读扫描，产出清单（用例、语义、数据集、计划文件）；
 * - apply：把「有 plan 的用例」汇总成套件文件（默认 <root>/suite.generated.json），
 *   幂等（内容不变不重写），无 plan 的用例列为 skipped 并说明原因。
 */

import fs from 'node:fs';
import path from 'node:path';

const CASE_DIRS = ['测试用例', '用例', 'cases'];

export class WorkspaceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    Object.assign(this, details);
  }
}

function walk(dir, depth, out) {
  if (depth > 6) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, depth + 1, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** 扫描工作区 */
export function scanWorkspace(root) {
  const absRoot = path.resolve(root);
  if (!fs.existsSync(absRoot)) throw new WorkspaceError('WORKSPACE_NOT_FOUND', `工作区不存在：${absRoot}`);
  const files = walk(absRoot, 0, []);

  const cases = [];
  const semantics = [];
  const datasets = [];
  const plans = [];

  for (const file of files) {
    const rel = path.relative(absRoot, file).replace(/\\/g, '/');
    const base = path.basename(file);
    const parent = path.basename(path.dirname(file));

    if (base.endsWith('.plan.json')) {
      plans.push({ file: rel, absPath: file, caseBase: base.replace(/\.plan\.json$/i, '') });
      continue;
    }
    if (base.endsWith('.semantic.md')) {
      semantics.push({ name: base.replace(/\.semantic\.md$/i, ''), file: rel, dir: parent });
      continue;
    }
    if (CASE_DIRS.includes(parent) && base.endsWith('.md')) {
      cases.push({ name: base.replace(/\.md$/i, ''), file: rel, absPath: file, dir: parent });
      continue;
    }
    if (parent === '数据集' || parent === 'datasets') {
      datasets.push({ file: rel, name: base });
    }
  }

  // 用例 ↔ 计划 关联
  const byDirBase = new Map(plans.map((p) => [`${path.posix.dirname(p.file)}/${p.caseBase}`, p]));
  for (const c of cases) {
    const key = `${path.posix.dirname(c.file)}/${c.name}`;
    const plan = byDirBase.get(key);
    c.plan = plan ? plan.file : null;
  }

  return { root: absRoot, cases, semantics, datasets, plans };
}

/**
 * 生成套件文件（幂等）。
 * @returns {{path:string, changed:boolean, suite:object, skipped:Array}}
 */
export function applyWorkspace(root, { suitePath, name } = {}) {
  const scan = scanWorkspace(root);
  const skipped = [];
  const tests = [];

  for (const c of scan.cases) {
    if (!c.plan) {
      skipped.push({ case: c.file, reason: 'NO_PLAN（先用 Agent 生成 StepIR 并 promote）' });
      continue;
    }
    tests.push({
      name: c.name,
      plan: c.plan,
      options: { tags: ['workspace'] },
    });
  }

  const suite = {
    name: name ?? (path.basename(scan.root) || 'workspace'),
    generatedBy: 'workspace.mjs',
    tests,
  };
  const target = path.resolve(suitePath ?? path.join(scan.root, 'suite.generated.json'));
  // 防越界写：套件文件必须落在工作区内
  const relTarget = path.relative(scan.root, target);
  if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) {
    throw new WorkspaceError('WORKSPACE_PATH_ESCAPE', `套件输出必须位于工作区内：${target}`);
  }
  const json = JSON.stringify(suite, null, 2);

  let changed = true;
  try {
    changed = fs.readFileSync(target, 'utf8') !== json;
  } catch {
    changed = true;
  }
  if (changed) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, json, 'utf8');
  }
  return { path: target, changed, suite, skipped, scan };
}
