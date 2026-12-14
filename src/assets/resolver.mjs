/**
 * 资产层级解析：数据集与业务语义的「公共级 / 用例级」双形态。
 *
 * 目录即层级（离用例越近优先级越高）：
 *   L0 公共级  <用例集根>/业务语义、数据集
 *   L1 域级    <域>/业务语义、数据集
 *   L2 中心级  <中心>/业务语义、数据集
 *   L3 用例级  <用例目录>/业务语义、数据集
 *
 * 规则（见 docs/EGOLITE-FIRST-TEST-FRAMEWORK.md §4.0）：
 * 1. 最近优先：L3 → L2 → L1 → L0，命中即用；
 * 2. 同名覆盖：下层生效，记录 resolvedFrom 与 shadowed；
 * 3. 同层重名：ASSET_AMBIGUOUS；
 * 4. 未命中：ASSET_NOT_FOUND；
 * 5. 显式跨层：@公共 / @域 / @中心 / @用例。
 *
 * 纯文件系统读取，不依赖 ego、不执行任何浏览器动作。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LEVELS = [
  { id: 'case', label: '用例', rank: 3, aliases: ['用例', 'case', 'cases'] },
  { id: 'center', label: '中心', rank: 2, aliases: ['中心', 'center'] },
  { id: 'domain', label: '域', rank: 1, aliases: ['域', 'domain'] },
  { id: 'public', label: '公共', rank: 0, aliases: ['公共', 'public', 'common'] },
];

export const KIND_DIRS = {
  semantics: ['业务语义', '语义', 'semantics'],
  datasets: ['数据集', 'datasets'],
};

export class AssetError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AssetError';
    this.code = code;
    this.details = details;
  }
}

/** 解析 @层级 前缀；返回 {levelId|null, name} */
export function parseLevelPrefix(ref) {
  const text = String(ref).trim();
  const m = text.match(/^@([^:：]+)[:：](.+)$/);
  if (!m) return { levelId: null, name: text };
  const label = m[1].trim().toLowerCase();
  const level = LEVELS.find(
    (l) => l.id === label || l.label === label || l.aliases.some((a) => a.toLowerCase() === label),
  );
  if (!level) {
    throw new AssetError('ASSET_LEVEL_UNKNOWN', `未知层级前缀 @${m[1]}（可用：公共/域/中心/用例）`);
  }
  return { levelId: level.id, name: m[2].trim() };
}

/**
 * 从用例文件推断层级目录。
 * 约定：用例文件位于 <用例目录>/测试用例/<file>.md；
 * 若文件所在目录本身是「测试用例/用例/cases」，则用例目录 = 其父目录；
 * 否则用例目录 = 文件所在目录。
 */
export function inferLevelDirs(caseFilePath, options = {}) {
  const abs = path.resolve(caseFilePath);
  const fileDir = path.dirname(abs);
  const fileDirName = path.basename(fileDir).toLowerCase();
  const caseRoot = ['测试用例', '用例', 'cases'].includes(fileDirName) ? path.dirname(fileDir) : fileDir;

  // 工作区边界：显式传入 > .git/_meta.json > 工作区内资产目录 > 当前工作目录（用例位于其下时）。
  // 找不到边界时**只取用例自身层级**（宁可少解析，也不上溯到用户目录读别人的同名资产）。
  const explicit = options.boundary ? path.resolve(options.boundary) : null;
  const cwd = process.cwd();
  const boundary = explicit
    ?? findWorkspaceRoot(caseRoot)
    ?? (isWithin(cwd, caseRoot) ? path.resolve(cwd) : null);

  const dirs = [];
  let cursor = caseRoot;
  const maxLevels = boundary ? LEVELS.length : 1;
  for (const level of LEVELS.slice(0, maxLevels)) {
    dirs.push({ level, dir: cursor });
    const next = path.dirname(cursor);
    if (next === cursor) break;
    if (boundary && !isWithin(boundary, cursor)) break;
    if (boundary && path.resolve(cursor) === boundary) {
      // 到达工作区根：仍是有效层级（公共级），但不再向上
      break;
    }
    cursor = next;
  }
  return dirs;
}

/** 判断 child 是否位于 root 之内（含自身） */
function isWithin(root, child) {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 向上查找工作区根：_meta.json / .git / 资产目录；到用户目录或盘符根即停 */
function findWorkspaceRoot(start) {
  const home = path.resolve(os.homedir());
  let cursor = path.resolve(start);
  for (let i = 0; i < 8; i += 1) {
    // 用户目录/盘符根不是工作区边界（防止读到别的项目资产）
    if (cursor === home || path.dirname(cursor) === cursor) return null;
    if (
      fs.existsSync(path.join(cursor, '_meta.json')) ||
      fs.existsSync(path.join(cursor, '.git'))
    ) {
      return cursor;
    }
    const next = path.dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  return null;
}

/** 是否找到了工作区边界（供 CLI 告警） */
export function hasWorkspaceBoundary(caseFilePath, workspaceRoot) {
  const abs = path.resolve(caseFilePath);
  const fileDir = path.dirname(abs);
  const fileDirName = path.basename(fileDir).toLowerCase();
  const caseRoot = ['测试用例', '用例', 'cases'].includes(fileDirName) ? path.dirname(fileDir) : fileDir;
  if (workspaceRoot) return true;
  if (findWorkspaceRoot(caseRoot)) return true;
  return isWithin(process.cwd(), caseRoot);
}

function readDirSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function findKindDirs(levelDir, kind) {
  const found = [];
  for (const name of KIND_DIRS[kind]) {
    const full = path.join(levelDir, name);
    try {
      if (fs.statSync(full).isDirectory()) found.push(full);
    } catch {
      // 不存在
    }
  }
  return found;
}

/** 列出某一层级某类资产的候选文件（不递归；语义/数据集均单层） */
function listAssetFiles(levelDir, kind) {
  const files = [];
  for (const dir of findKindDirs(levelDir, kind)) {
    for (const entry of readDirSafe(dir)) {
      if (entry.isFile()) files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

/** 语义文件名匹配：name 或 name.semantic.md */
function matchSemantic(fileBase, name) {
  const wanted = name.toLowerCase();
  const base = fileBase.toLowerCase();
  return base === wanted || base === `${wanted}.semantic.md` || base === `${wanted}.md`;
}

function matchDataset(fileBase, name) {
  return fileBase.toLowerCase() === String(name).toLowerCase();
}

/**
 * 解析资产引用。
 * @param {{caseFilePath:string, kind:'semantics'|'datasets', ref:string}} input
 * @returns {{name:string, path:string, level:{id:string,label:string,rank:number}, shadowed:Array<{path:string,level:string}>}}
 */
export function resolveAsset({ caseFilePath, kind, ref, workspaceRoot }) {
  const { levelId, name } = parseLevelPrefix(ref);
  if (!name) throw new AssetError('ASSET_NAME_EMPTY', '资产引用为空');

  const levelDirs = inferLevelDirs(caseFilePath, workspaceRoot ? { boundary: workspaceRoot } : {});
  const ordered = levelId
    ? levelDirs.filter((d) => d.level.id === levelId)
    : levelDirs;
  if (levelId && ordered.length === 0) {
    throw new AssetError('ASSET_LEVEL_UNKNOWN', `未知层级 ${levelId}`);
  }

  const matcher = kind === 'semantics' ? matchSemantic : matchDataset;
  const hits = [];
  for (const { level, dir } of ordered) {
    const files = listAssetFiles(dir, kind).filter((f) => matcher(path.basename(f), name));
    if (files.length > 1) {
      throw new AssetError('ASSET_AMBIGUOUS', `同层重名：${name} 在 ${dir} 命中 ${files.length} 个文件`, {
        files,
        level: level.id,
      });
    }
    if (files.length === 1) hits.push({ level, path: files[0] });
  }

  if (hits.length === 0) {
    throw new AssetError('ASSET_NOT_FOUND', `未找到${kind === 'semantics' ? '业务语义' : '数据集'}：${name}`, {
      searched: ordered.map((d) => d.dir),
    });
  }
  const [first, ...rest] = hits;
  return {
    name,
    path: first.path,
    level: first.level,
    shadowed: rest.map((h) => ({ path: h.path, level: h.level.id })),
  };
}

/** 列出用例可用的全部资产（按层级分组） */
export function listAssets(caseFilePath, options = {}) {
  const levelDirs = inferLevelDirs(caseFilePath, options.workspaceRoot ? { boundary: options.workspaceRoot } : {});
  return levelDirs.map(({ level, dir }) => ({
    level,
    dir,
    semantics: listAssetFiles(dir, 'semantics').map((p) => path.basename(p)),
    datasets: listAssetFiles(dir, 'datasets').map((p) => path.basename(p)),
  }));
}
