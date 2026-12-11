/**
 * 资产引用扫描（方案 P0-2b）。
 *
 * 用途：修改公共语义/数据集前，列出所有直接或间接引用它的用例与语义。
 * 只读扫描，纯文件系统；支持：
 * - 用例 Markdown 中的 `{{语义名}}` 引用（含行内调用）
 * - 语义文件正文中的 `{{语义名}}` 引用（语义嵌套）
 * - 数据集引用：front-matter/dataset 字段或 `{{附件:名}}` / `{{数据集@层级:名}}`
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseNlCase } from '../parser/nl-case.mjs';
import { parseFrontMatter } from '../parser/semantic.mjs';

const SEMANTIC_REF = /\{\{\s*([^{}]+?)\s*\}\}/g;
const ASSET_DIRS = { semantics: ['业务语义', '语义', 'semantics'], datasets: ['数据集', 'datasets'] };

function walkFiles(root, depth = 0) {
  if (depth > 6) return [];
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, depth + 1));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

function refsInText(text) {
  const refs = [];
  for (const m of String(text).matchAll(SEMANTIC_REF)) {
    const raw = m[1].trim();
    // 忽略参数赋值形式（在行内语义调用里，后半段是 args）
    refs.push(raw);
  }
  return refs;
}

/**
 * 扫描工作区中对指定资产的引用。
 * @param {string} root 工作区根
 * @param {string} name 资产名（语义名或数据集文件名）
 * @param {'semantics'|'datasets'} kind
 * @returns {{name:string, kind:string, references:Array<{file:string, type:'case'|'semantic', line?:number, via?:string}>}}
 */
export function findAssetReferences(root, name, kind = 'semantics') {
  const absRoot = path.resolve(root);
  const target = String(name).trim();
  const references = [];

  for (const file of walkFiles(absRoot)) {
    const base = path.basename(file);
    // 语义文件
    if (base.endsWith('.semantic.md')) {
      let text;
      try { text = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); } catch { continue; }
      // 数据集引用：front-matter（dataset/files）或正文 {{附件:...}}
      if (kind === 'datasets') {
        const fmText = text.split(/\r?\n---\r?\n/)[0] ?? '';
        const hit = new RegExp(`(?:dataset|files?)\\s*[:：].*${escapeRegExp(target)}`, 'i').test(fmText) ||
          text.includes(`{{附件:${target}}}`) || text.includes(`{{数据集:${target}}}`);
        if (hit) references.push({ file: rel(absRoot, file), type: 'semantic', via: 'front-matter/attachment' });
        continue;
      }
      if (!base.includes(`${target}.semantic.md`)) {
        const refs = refsInText(text);
        if (refs.some((r) => r === target || r.startsWith(`${target} `) || r.startsWith(`${target}@`))) {
          references.push({ file: rel(absRoot, file), type: 'semantic', via: 'inline' });
        }
      }
      continue;
    }

    // 用例文件（含「操作步骤」的 Markdown）
    let text;
    try { text = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); } catch { continue; }
    if (!text.includes('## 操作步骤') && !text.includes('## 测试步骤') && !text.includes('## 步骤')) continue;

    if (kind === 'datasets') {
      const hit = text.includes(`{{附件:${target}}}`) || text.includes(`{{数据集:${target}}}`) ||
        new RegExp(`(?:dataset|关联数据文件)\\s*[:：].*${escapeRegExp(target)}`, 'i').test(text);
      if (hit) {
        const parsed = safeParseCase(text, file);
        references.push({ file: rel(absRoot, file), type: 'case', via: 'dataset/attachment', caseName: parsed?.name ?? null });
      }
      continue;
    }

    const parsed = safeParseCase(text, file);
    if (!parsed) continue;
    for (const step of parsed.steps) {
      const refs = refsInText(step.text);
      const hit = refs.find((r) => r === target || r.startsWith(`${target} `) || r.startsWith(`${target}@`));
      if (hit) {
        references.push({
          file: rel(absRoot, file), type: 'case', line: step.no,
          via: `{{${hit}}}`.slice(0, 80), caseName: parsed.name ?? null,
        });
        break;
      }
    }
  }

  return { name: target, kind, references };
}

function safeParseCase(text, file) {
  try {
    return parseNlCase(text, { sourcePath: file });
  } catch {
    return null;
  }
}

function rel(root, file) {
  return path.relative(root, file).replace(/\\/g, '/');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 列出工作区所有资产（语义/数据集）及其所属层级 */
export function listWorkspaceAssets(root) {
  const absRoot = path.resolve(root);
  const result = { semantics: [], datasets: [] };
  for (const file of walkFiles(absRoot)) {
    const base = path.basename(file);
    const dir = path.basename(path.dirname(file));
    if (base.endsWith('.semantic.md')) {
      result.semantics.push({ name: base.replace(/\.semantic\.md$/i, ''), file: rel(absRoot, file), dir });
    } else if (ASSET_DIRS.datasets.includes(dir)) {
      result.datasets.push({ name: base, file: rel(absRoot, file), dir });
    }
  }
  return result;
}
