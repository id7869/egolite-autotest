/**
 * NL 用例解析器：兼容「资信开户.md」这类现有 Markdown 格式。
 *
 * 支持格式（真实数据集实测）：
 *   # 任意标题
 *   - 用例名称：资信开户
 *   - 被测地址：https://...
 *   - 关联数据文件：
 *   - 前置条件：
 *   ## 操作步骤
 *   1. 第一步文本
 *   2. 第二步文本（可跨行续写）
 *   ## 预期结果
 *   - 断言文本
 *
 * 解析纪律：
 * - 不猜测语义：只做结构解析与字面提取，不做任何动作映射；
 * - 参数【...】与变量 {{...}} 只做「提取 + 位置记录」，替换在执行期；
 * - 行号保留 sourceLine（1 基），便于证据回溯。
 */

/** 中英文小节别名 */
const SECTION_STEPS = ['操作步骤', '测试步骤', '步骤', 'steps'];
const SECTION_EXPECT = ['预期结果', '期望结果', '预期', 'expected', 'expectations'];

const META_LINE = /^\s*[-*]\s*([^：:]+)[：:]\s*(.*)$/;
const STEP_LINE = /^\s*(\d+)\s*[.、)]\s*(.*)$/;
const BULLET_LINE = /^\s*[-*]\s+(.*)$/;
const HEADING = /^\s*(#{1,6})\s*(.*)$/;
const VAR_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const PARAM_PATTERN = /【([^】]*)】/g;

/** 提取 {{变量}}（去重、保序） */
export function extractVariables(text) {
  const found = [];
  for (const m of String(text).matchAll(VAR_PATTERN)) {
    const name = m[1];
    if (name && !found.includes(name)) found.push(name);
  }
  return found;
}

/** 提取【字面参数】 */
export function extractParams(text) {
  const found = [];
  for (const m of String(text).matchAll(PARAM_PATTERN)) found.push(m[1]);
  return found;
}

function normalizeSection(title) {
  return String(title).trim().toLowerCase();
}

function isSection(title, aliases) {
  const t = normalizeSection(title);
  return aliases.some((a) => t === a.toLowerCase() || t.startsWith(a.toLowerCase()));
}

/**
 * 解析 NL 用例 Markdown。
 * @param {string} text Markdown 原文
 * @param {{sourcePath?: string}} [options]
 * @returns {{
 *   name: string, baseUrl: string|null, meta: Record<string,string>,
 *   steps: Array<{no:number, text:string, sourceLine:number, params:string[], variables:string[]}>,
 *   expectations: Array<{text:string, sourceLine:number, params:string[], variables:string[]}>,
 *   sourcePath: string|null, warnings: string[]
 * }}
 */
export function parseNlCase(text, options = {}) {
  const src = String(text).replace(/^﻿/, '');
  const lines = src.split(/\r?\n/);
  const warnings = [];
  const meta = {};
  const steps = [];
  const expectations = [];

  let section = 'meta'; // meta | steps | expectations | other
  let current = null;

  const flush = () => {
    if (!current) return;
    current.text = current.parts.join('\n').trim();
    delete current.parts;
    if (!current.text) {
      if (current.kind === 'step') steps.pop();
      else expectations.pop();
    } else {
      current.params = extractParams(current.text);
      current.variables = extractVariables(current.text);
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    const heading = raw.match(HEADING);
    if (heading) {
      // 一级标题只是文档标题，不结束元信息段（真实用例：`# 测试用例模板` 后才是 `- 用例名称：…`）
      if (heading[1].length === 1) continue;
      flush();
      const title = heading[2];
      if (isSection(title, SECTION_STEPS)) section = 'steps';
      else if (isSection(title, SECTION_EXPECT)) section = 'expectations';
      else section = 'other';
      continue;
    }

    if (section === 'meta') {
      const m = raw.match(META_LINE);
      if (m) {
        const key = m[1].trim();
        const value = m[2].trim();
        if (key) meta[key] = value;
      }
      continue;
    }

    if (section === 'steps') {
      const step = raw.match(STEP_LINE);
      if (step) {
        flush();
        current = { kind: 'step', no: Number(step[1]), sourceLine: lineNo, parts: [step[2]] };
        steps.push(current);
        continue;
      }
      if (raw.trim() === '') { flush(); continue; }
      if (current) { current.parts.push(raw.trim()); continue; }
      warnings.push(`第 ${lineNo} 行在「操作步骤」下但无法归属：${raw.slice(0, 40)}`);
      continue;
    }

    if (section === 'expectations') {
      const bullet = raw.match(BULLET_LINE);
      if (bullet) {
        flush();
        current = { kind: 'expectation', sourceLine: lineNo, parts: [bullet[1]] };
        expectations.push(current);
        continue;
      }
      if (raw.trim() === '') { flush(); continue; }
      if (current) { current.parts.push(raw.trim()); continue; }
      warnings.push(`第 ${lineNo} 行在「预期结果」下但无法归属：${raw.slice(0, 40)}`);
      continue;
    }
    // other 段：忽略
  }
  flush();

  // 步骤号连续性检查（只告警，不改写）
  for (let idx = 0; idx < steps.length; idx += 1) {
    if (steps[idx].no !== idx + 1) {
      warnings.push(`步骤号不连续：第 ${idx + 1} 个步骤编号为 ${steps[idx].no}`);
      break;
    }
  }

  const name = meta['用例名称'] || meta['名称'] || meta.name || '';
  const baseUrl = meta['被测地址'] || meta['地址'] || meta.baseUrl || null;

  return {
    name,
    baseUrl,
    meta,
    steps: steps.map((s) => ({
      no: s.no,
      text: s.text,
      sourceLine: s.sourceLine,
      params: s.params,
      variables: s.variables,
    })),
    expectations: expectations.map((e) => ({
      text: e.text,
      sourceLine: e.sourceLine,
      params: e.params,
      variables: e.variables,
    })),
    sourcePath: options.sourcePath ?? null,
    warnings,
  };
}
