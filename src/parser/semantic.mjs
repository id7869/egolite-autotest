/**
 * 业务语义解析器：`.semantic.md` = 极简 front-matter + NL 正文。
 *
 * front-matter（与 pw-auto 的 workspace 约定同构，独立实现）：
 *   ---
 *   name: 登录中台
 *   description: 可选
 *   params:
 *     - name: 企业id
 *       required: true
 *       defaultValue: "10000001"
 *   ---
 *   打开中台系统…企业id【{{企业id}}】…
 *
 * 纪律：
 * - 语义正文只认形参 {{param}}，不认数据集列；
 * - 未知 front-matter 字段直接报错（避免拼写错误被静默忽略）；
 * - 参数名必须是安全标识符（展开后成为对象键）。
 */

import { AssetError } from '../assets/resolver.mjs';

export const SEMANTIC_PARAM_PATTERN = /^[A-Za-z_一-龥][A-Za-z0-9_一-龥]{0,63}$/;

const KNOWN_KEYS = new Set(['name', 'description', 'params', 'tags']);

function parseScalar(value) {
  const v = value.trim();
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^".*"$/.test(v) || /^'.*'$/.test(v)) return v.slice(1, -1);
  return v;
}

/** 解析极简 front-matter + params 列表 */
export function parseFrontMatter(text) {
  const src = String(text).replace(/^﻿/, '');
  const lines = src.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    throw new AssetError('SEMANTIC_INVALID', '语义文件必须以 --- 开头的 front-matter 起始');
  }
  const meta = {};
  const params = [];
  let currentParam = null;
  let end = -1;

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '---') { end = i; break; }
    if (line.trim() === '' || line.trim().startsWith('#')) continue;

    const paramItem = line.match(/^\s*-\s*name\s*[:：]\s*(.+)$/);
    if (paramItem) {
      currentParam = { name: paramItem[1].trim(), required: false };
      params.push(currentParam);
      continue;
    }
    const kv = line.match(/^\s*([A-Za-z_][\w-]*)\s*[:：]\s*(.*)$/);
    if (kv) {
      const key = kv[1];
      const value = kv[2];
      if (currentParam && ['required', 'defaultValue', 'description'].includes(key)) {
        if (key === 'required') currentParam.required = parseScalar(value) === true;
        else if (key === 'defaultValue') currentParam.defaultValue = parseScalar(value);
        else currentParam.description = parseScalar(value);
        continue;
      }
      if (!KNOWN_KEYS.has(key)) {
        throw new AssetError('SEMANTIC_INVALID', `语义 front-matter 未知字段：${key}`);
      }
      if (key === 'params') continue;
      meta[key] = parseScalar(value);
      currentParam = null;
      continue;
    }
    // 顶层数组值（如 tags 的多行形式）暂不支持
    if (/^\s+-\s+/.test(line)) continue;
    throw new AssetError('SEMANTIC_INVALID', `语义 front-matter 无法解析的行：${line.trim()}`);
  }

  if (end < 0) throw new AssetError('SEMANTIC_INVALID', '语义 front-matter 缺少结束 ---');

  for (const p of params) {
    if (!SEMANTIC_PARAM_PATTERN.test(p.name)) {
      throw new AssetError('SEMANTIC_INVALID', `参数名不合法：${p.name}（只允许字母/数字/下划线/中文）`);
    }
  }
  const names = new Set();
  for (const p of params) {
    if (names.has(p.name)) throw new AssetError('SEMANTIC_INVALID', `参数重名：${p.name}`);
    names.add(p.name);
  }

  return { meta, params, body: lines.slice(end + 1).join('\n'), bodyStartLine: end + 2 };
}

/** 解析语义文件 */
export function parseSemantic(text, options = {}) {
  const { meta, params, body, bodyStartLine } = parseFrontMatter(text);
  const name = meta.name;
  if (!name) throw new AssetError('SEMANTIC_INVALID', '语义缺少 name');

  const bodyLines = body.split(/\r?\n/);
  const steps = [];
  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const numbered = line.match(/^(\d+)\s*[.、)]\s*(.*)$/);
    steps.push({
      text: numbered ? numbered[2] : line,
      sourceLine: bodyStartLine + i,
      params: params.map((p) => p.name),
    });
  }
  if (steps.length === 0) throw new AssetError('SEMANTIC_INVALID', `语义 ${name} 正文为空`);

  return {
    name,
    description: meta.description ?? '',
    params,
    steps,
    sourcePath: options.sourcePath ?? null,
  };
}

const PARAM_REF = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** 把语义正文中的 {{param}} 用实参替换；缺参且无默认值 → 报错 */
export function expandSemantic(semantic, args = {}) {
  const values = {};
  for (const p of semantic.params) {
    const provided = Object.prototype.hasOwnProperty.call(args, p.name);
    if (provided) values[p.name] = String(args[p.name]);
    else if (p.defaultValue !== undefined) values[p.name] = String(p.defaultValue);
    else if (p.required) {
      throw new AssetError('SEMANTIC_PARAM_MISSING', `语义 ${semantic.name} 缺少必填参数：${p.name}`);
    } else {
      values[p.name] = '';
    }
  }
  const unknown = Object.keys(args).filter((k) => !semantic.params.some((p) => p.name === k));
  if (unknown.length > 0) {
    throw new AssetError('SEMANTIC_PARAM_UNKNOWN', `语义 ${semantic.name} 收到未声明参数：${unknown.join(', ')}`);
  }

  return semantic.steps.map((s) => ({
    text: s.text.replace(PARAM_REF, (m, key) => (Object.prototype.hasOwnProperty.call(values, key.trim()) ? values[key.trim()] : m)),
    sourceLine: s.sourceLine,
    origin: `semantic:${semantic.name}`,
  }));
}
