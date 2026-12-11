/**
 * 数据集解析（框架通用能力）。
 *
 * 支持两类（与资产层级配合）：
 * - table：CSV / JSON 行数据，逐行执行；首行为列名
 * - files：附件清单，供 upload / setInputFiles 使用
 *
 * 与前端无关；只做纯解析与变量替换。
 */

import fs from 'node:fs';
import path from 'node:path';

export class DatasetError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'DatasetError';
    this.code = code;
    Object.assign(this, details);
  }
}

/** 极简 CSV 解析：支持双引号包裹、转义双引号、CRLF；不支持跨行字段 */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const lines = src.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new DatasetError('DATASET_EMPTY', 'CSV 为空');

  const parseLine = (line) => {
    const cells = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            current += '"';
            i += 1;
          } else {
            quoted = false;
          }
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ',') {
        cells.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current);
    return cells.map((c) => c.trim());
  };

  const columns = parseLine(lines[0]);
  if (columns.length === 0 || columns.some((c) => c === '')) {
    throw new DatasetError('DATASET_INVALID', 'CSV 首行必须是非空列名');
  }
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = parseLine(lines[i]);
    if (cells.length !== columns.length) {
      throw new DatasetError('DATASET_INVALID', `第 ${i + 1} 行列数 ${cells.length} 与表头 ${columns.length} 不一致`);
    }
    rows.push(Object.fromEntries(columns.map((col, idx) => [col, cells[idx]])));
  }
  return { columns, rows };
}

/** JSON 数据集：数组对象 或 {columns, rows} */
export function parseJsonDataset(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch (error) {
    throw new DatasetError('DATASET_INVALID', `JSON 解析失败：${error.message}`);
  }
  if (Array.isArray(data)) {
    if (data.length === 0) throw new DatasetError('DATASET_EMPTY', 'JSON 数据集为空数组');
    if (!data.every((row) => row && typeof row === 'object' && !Array.isArray(row))) {
      throw new DatasetError('DATASET_INVALID', 'JSON 数据集必须是对象数组');
    }
    const columns = [...new Set(data.flatMap((row) => Object.keys(row)))];
    return { columns, rows: data.map((row) => Object.fromEntries(columns.map((c) => [c, String(row[c] ?? '')]))) };
  }
  if (data && Array.isArray(data.rows) && Array.isArray(data.columns)) {
    return { columns: data.columns.map(String), rows: data.rows };
  }
  throw new DatasetError('DATASET_INVALID', 'JSON 数据集必须是对象数组，或 {columns, rows}');
}

/** 按扩展名解析数据集文件 */
export function loadDataset(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new DatasetError('DATASET_NOT_FOUND', `数据集文件不存在：${abs}`);
  const text = fs.readFileSync(abs, 'utf8');
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.csv') return { ...parseCsv(text), path: abs, kind: 'table' };
  if (ext === '.json') return { ...parseJsonDataset(text), path: abs, kind: 'table' };
  throw new DatasetError('DATASET_UNSUPPORTED', `不支持的数据集类型：${ext}（支持 .csv / .json）`);
}

/** 列出目录下的附件（files 数据集） */
export function listDatasetFiles(dirPath) {
  const abs = path.resolve(dirPath);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => path.join(abs, entry.name));
}

const VARIABLE = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** 收集对象中所有 {{变量}} */
export function collectVariables(value) {
  const found = new Set();
  const visit = (node) => {
    if (typeof node === 'string') {
      for (const m of node.matchAll(VARIABLE)) found.add(m[1]);
    } else if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(visit);
    }
  };
  visit(value);
  return [...found];
}

/** 用一行数据替换 {{列}}；未提供的变量保持原样并记录 */
export function applyRow(value, row) {
  const missing = new Set();
  const replaceString = (text) =>
    text.replace(VARIABLE, (match, key) => {
      const name = key.trim();
      if (Object.prototype.hasOwnProperty.call(row, name)) return String(row[name]);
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

const ATTACHMENT = /\{\{\s*附件[:：]\s*([^{}]+?)\s*\}\}/g;

/**
 * 解析附件引用：`{{附件:测试附件.png}}` → 绝对路径。
 * 文件缺失时抛 ASSET_NOT_FOUND（不静默替换成空）。
 */
export function resolveAttachments(steps, filesDir) {
  if (!filesDir) return steps;
  const dir = path.resolve(filesDir);
  const resolveName = (name) => {
    const file = path.resolve(dir, name);
    if (!file.startsWith(dir + path.sep) && file !== dir) {
      throw new DatasetError('ASSET_INVALID', `附件路径越界：${name}`);
    }
    if (!fs.existsSync(file)) {
      throw new DatasetError('ASSET_NOT_FOUND', `附件不存在：${name}（目录 ${dir}）`, { name, dir });
    }
    return file;
  };
  const visit = (node) => {
    if (typeof node === 'string') {
      return node.replace(ATTACHMENT, (_m, name) => resolveName(String(name).trim()));
    }
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    }
    return node;
  };
  return visit(steps);
}

/** 把一组步骤按数据集展开为逐行执行单元 */
export function expandByDataset(steps, dataset) {
  if (!dataset || !Array.isArray(dataset.rows) || dataset.rows.length === 0) {
    return [{ rowIndex: null, row: null, steps }];
  }
  return dataset.rows.map((row, index) => {
    const expanded = steps.map((step) => {
      const { value, missing } = applyRow(step, row);
      return missing.length > 0 ? { ...value, unresolvedVariables: missing } : value;
    });
    return { rowIndex: index, row, steps: expanded };
  });
}
