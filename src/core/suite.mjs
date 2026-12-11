/**
 * 套件定义加载（框架通用能力）。
 *
 * 套件文件（JSON）：
 * {
 *   "name": "资信中心",
 *   "defaults": { "retries": 0, "tags": [] },
 *   "tests": [
 *     {
 *       "name": "资信开户-查询",
 *       "nlCase": "测试用例/资信开户.md",     // 或 steps: [...]
 *       "dataset": "数据集/客户.csv",          // 可选，相对套件文件
 *       "options": { "retries": 1, "tags": ["smoke"] }
 *     }
 *   ]
 * }
 *
 * 说明：nlCase 只做「解析 + 语义展开」得到计划；真正的 StepIR 由 Agent/人工产出。
 * 若同时提供 steps，则直接用 steps（推荐，便于审计）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadDataset } from './dataset.mjs';

export class SuiteLoadError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SuiteLoadError';
    this.code = code;
    Object.assign(this, details);
  }
}

export function loadSuiteFile(filePath, resolvePlan) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new SuiteLoadError('SUITE_NOT_FOUND', `套件文件不存在：${abs}`);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^﻿/, ''));
  } catch (error) {
    throw new SuiteLoadError('SUITE_INVALID', `套件 JSON 解析失败：${error.message}`);
  }
  if (!data || !Array.isArray(data.tests)) {
    throw new SuiteLoadError('SUITE_INVALID', '套件必须包含 tests 数组');
  }
  const baseDir = path.dirname(abs);
  const defaults = data.defaults ?? {};

  const tests = data.tests.map((entry, index) => {
    const name = entry.name ?? `test-${index + 1}`;
    let steps = entry.steps;

    if (!steps && entry.nlCase) {
      const casePath = path.resolve(baseDir, entry.nlCase);
      // NL 用例只是「生成输入」：必须先由 Agent/人工产出 StepIR。
      // 直接执行计划会得到「不支持的动作：undefined」，因此在加载期拦截并给出明确指引。
      throw new SuiteLoadError(
        'SUITE_NL_NEEDS_STEPIR',
        `测试「${name}」只提供了 nlCase（NL 计划），不能直接执行。\n` +
          `请先运行：node src/cli.mjs plan "${entry.nlCase}" --json > plan.json，\n` +
          `由 Agent/人工把计划落地为 StepIR（每步含 action），再用 steps 或 plan 字段引用。`,
        { test: name, nlCase: entry.nlCase },
      );
    }
    if (!steps && entry.plan) {
      const planPath = path.resolve(baseDir, entry.plan);
      let plan;
      try {
        plan = JSON.parse(fs.readFileSync(planPath, 'utf8').replace(/^﻿/, ''));
      } catch (error) {
        throw new SuiteLoadError('SUITE_INVALID', `测试「${name}」的计划文件读取失败：${error.message}`);
      }
      steps = plan.steps ?? plan;
      const missingAction = (steps ?? []).findIndex((s) => !s || typeof s.action !== 'string');
      if (missingAction >= 0) {
        throw new SuiteLoadError(
          'SUITE_NL_NEEDS_STEPIR',
          `测试「${name}」的计划文件第 ${missingAction + 1} 步缺少 action（仍是 NL 计划，不是 StepIR）`,
          { test: name, plan: entry.plan, index: missingAction },
        );
      }
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new SuiteLoadError('SUITE_INVALID', `测试 ${name} 缺少 steps、plan 或 nlCase`);
    }
    // 统一守卫：所有来源的步骤都必须含 action
    const badIndex = steps.findIndex((s) => !s || typeof s.action !== 'string');
    if (badIndex >= 0) {
      throw new SuiteLoadError(
        'SUITE_INVALID',
        `测试「${name}」第 ${badIndex + 1} 步缺少 action（StepIR 必填）`,
        { test: name, index: badIndex },
      );
    }

    let dataset = null;
    const datasetRef = entry.dataset ?? defaults.dataset;
    if (datasetRef) {
      const datasetPath = path.resolve(baseDir, datasetRef);
      const ext = path.extname(datasetPath).toLowerCase();
      // 目录视为 files 数据集（附件）
      if (fs.existsSync(datasetPath) && fs.statSync(datasetPath).isDirectory()) {
        dataset = { kind: 'files', dir: datasetPath, rows: [], columns: [] };
      } else {
        dataset = loadDataset(datasetPath);
      }
    }

    const options = { ...defaults, ...(entry.options ?? {}), tags: entry.options?.tags ?? defaults.tags ?? [] };
    // files 数据集：把目录作为附件根，供 {{附件:名}} 解析
    if (dataset?.kind === 'files') options.filesDir = dataset.dir;
    return { name, steps, dataset, options };
  });

  return { name: data.name ?? path.basename(abs, '.json'), tests };
}
