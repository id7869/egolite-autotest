/**
 * 计划构建（NL → NLCase + 语义展开），CLI 与 HTTP 服务共用。
 *
 * 只做解析与展开，不执行、不触浏览器。
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseNlCase } from '../parser/nl-case.mjs';
import { parseSemantic, expandSemantic } from '../parser/semantic.mjs';
import { resolveAsset, hasWorkspaceBoundary, AssetError } from '../assets/resolver.mjs';

/** 极简参数串解析：`企业id=1 账号=2` */
export function parseArgs(text) {
  const args = {};
  const re = /([^\s=：]+)\s*[=：]\s*([^\s]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) args[m[1]] = m[2];
  return args;
}

/**
 * 构建执行计划。
 * @param {string} caseFile 用例文件绝对/相对路径
 * @param {(file:string)=>string} readUtf8 读取函数（便于测试注入）
 */
export function buildPlan(caseFile, readUtf8, options = {}) {
  const read = readUtf8 ?? ((f) => fs.readFileSync(path.resolve(f), 'utf8').replace(/^﻿/, ''));
  const parsed = parseNlCase(read(caseFile), { sourcePath: path.resolve(caseFile) });
  const warnings = [...parsed.warnings];
  if (!hasWorkspaceBoundary(caseFile, options.workspaceRoot)) {
    warnings.push('未找到工作区边界（_meta.json/.git/业务语义/数据集）：资产层级仅用例自身一级；建议用 --root 指定工作区');
  }
  const semanticCache = new Map();
  const planSteps = [];

  const loadSemantic = (ref) => {
    const resolved = resolveAsset({ caseFilePath: caseFile, kind: 'semantics', ref, workspaceRoot: options.workspaceRoot });
    if (semanticCache.has(resolved.path)) return { ...semanticCache.get(resolved.path), resolved };
    const semantic = parseSemantic(read(resolved.path), { sourcePath: resolved.path });
    semanticCache.set(resolved.path, semantic);
    return { ...semantic, resolved };
  };

  const trySemantic = (text) => {
    const m = text.match(/^\{\{\s*([^{}]+?)\s*\}\}\s*(.*)$/);
    if (!m) return null;
    try {
      return { semantic: loadSemantic(m[1]), args: parseArgs(m[2]) };
    } catch (error) {
      if (error instanceof AssetError && error.code === 'ASSET_NOT_FOUND') return null;
      throw error;
    }
  };

  for (const step of parsed.steps) {
    const whole = trySemantic(step.text);
    if (whole) {
      for (const [i, line] of expandSemantic(whole.semantic, whole.args).entries()) {
        planSteps.push({
          id: `s${step.no}_${i + 1}`, nlLine: step.no, intent: line.text,
          source: 'semantic', semantic: whole.semantic.name,
          resolvedFrom: whole.semantic.resolved.level.id,
        });
      }
      continue;
    }
    const inline = step.text.match(/\{\{\s*([^{}]+?)\s*\}\}/);
    if (inline) {
      const inlineSemantic = trySemantic(step.text.slice(inline.index));
      if (inlineSemantic) {
        const prefix = step.text.slice(0, inline.index).trim();
        if (prefix) planSteps.push({ id: `s${step.no}_0`, nlLine: step.no, intent: prefix, source: 'case' });
        for (const [i, line] of expandSemantic(inlineSemantic.semantic, inlineSemantic.args).entries()) {
          planSteps.push({
            id: `s${step.no}_${i + 1}`, nlLine: step.no, intent: line.text,
            source: 'semantic', semantic: inlineSemantic.semantic.name,
            resolvedFrom: inlineSemantic.semantic.resolved.level.id,
          });
        }
        continue;
      }
    }
    planSteps.push({
      id: `s${step.no}`, nlLine: step.no, intent: step.text, source: 'case',
      variables: step.variables, params: step.params,
    });
  }

  const referencedVars = [...new Set(planSteps.flatMap((s) => s.variables ?? []))];
  if (referencedVars.length > 0) warnings.push(`用例引用了数据集变量：${referencedVars.join(', ')}（执行前需绑定数据集）`);

  return {
    case: {
      name: parsed.name, baseUrl: parsed.baseUrl, sourcePath: path.resolve(caseFile),
      steps: parsed.steps.length, expectations: parsed.expectations.length,
    },
    steps: planSteps,
    expectations: parsed.expectations,
    warnings,
  };
}
