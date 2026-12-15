/**
 * 凭据/敏感值引用（框架通用能力）。
 *
 * 目标：StepIR 与产物中不出现明文凭据。
 * - 语法：`{{secret:NAME}}`（可出现在任意字符串字段）
 * - 来源：显式传入的 secrets 映射 > 环境变量 NL_EGO_SECRET_<NAME> > 本机密钥文件
 * - 替换：执行前统一替换；产物落盘前统一脱敏为 `{{secret:NAME}}`
 *
 * 注意：ego 子进程不转发 shell 环境变量，因此替换在 Node 侧完成后
 * 才写入执行器的 input.json（该文件在临时目录，交付前删除）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SECRET_PATTERN = /\{\{\s*secret\s*:\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** 本机密钥文件默认位置（可选，不存在则忽略） */
export function defaultSecretsFile() {
  const base = process.env.NL_EGO_SECRETS_FILE;
  if (base) return base;
  return path.join(os.homedir(), '.nl-ego-test', 'secrets.json');
}

/** 从密钥文件读取（JSON 对象）；失败返回空对象，不抛错 */
export function loadSecretsFile(file = defaultSecretsFile()) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]));
  } catch {
    return {};
  }
}

/**
 * 汇总可用密钥：显式映射 > 环境变量 NL_EGO_SECRET_<NAME> > 密钥文件。
 * @param {Record<string,string>} [explicit]
 * @param {{file?:string, env?:NodeJS.ProcessEnv}} [options]
 */
export function collectSecrets(explicit = {}, options = {}) {
  const env = options.env ?? process.env;
  const fromFile = loadSecretsFile(options.file);
  const fromEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const m = /^NL_EGO_SECRET_(.+)$/.exec(key);
    if (m && value !== undefined && value !== '') fromEnv[m[1]] = String(value);
  }
  return { ...fromFile, ...fromEnv, ...explicit };
}

/** 收集对象中所有 `{{secret:NAME}}` 引用 */
export function collectSecretNames(value) {
  const found = new Set();
  const visit = (node) => {
    if (typeof node === 'string') {
      for (const m of node.matchAll(SECRET_PATTERN)) found.add(m[1]);
    } else if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(visit);
    }
  };
  visit(value);
  return [...found];
}

/**
 * 用 secrets 替换 `{{secret:NAME}}`。
 * 未提供的密钥保持原样并记录 missing（由调用方决定是否报错）。
 */
export function applySecrets(value, secrets = {}) {
  const missing = new Set();
  const replaceString = (text) =>
    text.replace(SECRET_PATTERN, (match, name) => {
      if (Object.prototype.hasOwnProperty.call(secrets, name)) return String(secrets[name]);
      missing.add(name);
      return match;
    });
  const visit = (node) => {
    if (typeof node === 'string') return replaceString(node);
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    }
    return node;
  };
  return { value: visit(value), missing: [...missing] };
}

/**
 * 脱敏：把已解析的密钥值回填为 `{{secret:NAME}}`，供产物落盘/报告使用。
 * 所有非空密钥值都参与脱敏（短值也必须处理，否则会泄漏）。
 * 替换按值长度降序，避免长值被短值先截断。
 */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactSecrets(value, secrets = {}) {
  const pairs = Object.entries(secrets)
    .filter(([, v]) => typeof v === 'string' && v.length > 0)
    .sort((a, b) => b[1].length - a[1].length);
  if (pairs.length === 0) return value;
  const markerByValue = new Map(pairs.map(([name, secret]) => [secret, `{{secret:${name}}}`]));
  // 单次 alternation：从左到右一次扫描，已替换出的 marker 不会被再次匹配（避免可重入污染）
  const pattern = new RegExp(pairs.map(([, secret]) => escapeRegExp(secret)).join('|'), 'g');
  const replaceString = (text) => text.replace(pattern, (match) => markerByValue.get(match) ?? match);
  const visit = (node) => {
    if (typeof node === 'string') return replaceString(node);
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    }
    return node;
  };
  return visit(value);
}

const TEXT_EXTENSIONS = new Set(['.json', '.jsonl', '.txt', '.yml', '.yaml', '.html', '.htm', '.xml', '.csv', '.md', '.log']);

/** 脱敏单个文件（仅文本类；JSON/JSONL 走结构化脱敏，避免短值破坏 JSON）。返回是否改写。 */
export function redactFile(filePath, secrets = {}) {
  if (Object.keys(secrets).length === 0) return false;
  const ext = path.extname(filePath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) return false;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    let redacted;
    if (ext === '.json' || ext === '.jsonl') {
      redacted = redactJsonText(raw, ext, secrets);
      if (redacted === null) redacted = redactSecrets(raw, secrets);
    } else {
      redacted = redactSecrets(raw, secrets);
    }
    if (redacted !== raw) {
      fs.writeFileSync(filePath, redacted, 'utf8');
      return true;
    }
  } catch {
    // 读取/写入失败不影响主流程
  }
  return false;
}

/** JSON/JSONL 结构化脱敏：只改字符串值，数字/布尔/结构保持不变 */
function redactJsonText(raw, ext, secrets) {
  if (ext === '.json') {
    try {
      const data = JSON.parse(raw);
      return JSON.stringify(redactSecrets(data, secrets));
    } catch {
      return null;
    }
  }
  const lines = raw.split('\n');
  const out = [];
  for (const line of lines) {
    if (line.trim() === '') { out.push(line); continue; }
    try {
      out.push(JSON.stringify(redactSecrets(JSON.parse(line), secrets)));
    } catch {
      out.push(redactSecrets(line, secrets));
    }
  }
  return out.join('\n');
}

/** 递归脱敏目录内所有文本文件（证据目录、keep 的 runDir）。 */
export function redactDirectory(dir, secrets = {}) {
  if (!dir || Object.keys(secrets).length === 0) return 0;
  let count = 0;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && redactFile(full, secrets)) count += 1;
    }
  };
  walk(dir);
  return count;
}
