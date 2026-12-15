#!/usr/bin/env node
/**
 * skill 只读自检：确认框架 CLI 与 ego 可用。
 *
 * 用法：node skills/nl-ego-test/scripts/verify.mjs
 * 只读，不启动浏览器、不创建 Space。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEgoBrowser } from '../../../src/ego/session.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');

const checks = [];

function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail });
  } catch (error) {
    checks.push({ name, ok: false, detail: String(error?.message ?? error) });
  }
}

check('框架 CLI 存在', () => {
  const p = path.join(ROOT, 'src', 'cli.mjs');
  if (!fs.existsSync(p)) throw new Error(`缺少 ${p}`);
  return p;
});

check('核心契约存在', () => {
  const files = ['src/core/actions.mjs', 'src/core/assertions.mjs', 'src/core/step-ir.mjs'];
  for (const f of files) if (!fs.existsSync(path.join(ROOT, f))) throw new Error(`缺少 ${f}`);
  return files.join(', ');
});

check('ego-browser 可执行文件', () => {
  const exe = resolveEgoBrowser();
  if (!exe) {
    // CI（Ubuntu runner）没有 ego lite：该项降级为提示，不阻断非 ego 门禁
    if (process.env.CI) return 'CI 环境跳过（无 ego lite）';
    throw new Error('未找到 ego-browser（可用 EGO_BROWSER_EXE 指定）');
  }
  return exe;
});

check('skill 参考文档', () => {
  const refs = [
    'nl-case-format.md', 'asset-hierarchy.md', 'semantics.md', 'step-ir.md',
    'error-categories.md', 'ego-pitfalls.md', 'human-handoff.md', 'evidence.md', 'troubleshooting.md',
    'native-first.md',
  ];
  const missing = refs.filter((r) => !fs.existsSync(path.join(HERE, '..', 'references', r)));
  if (missing.length > 0) throw new Error(`缺少参考文档：${missing.join(', ')}`);
  return `${refs.length} 篇`;
});

check('skill 模板与 API 客户端', () => {
  const files = ['templates/plan.md', 'templates/generate.md', 'scripts/api.mjs'];
  const missing = files.filter((r) => !fs.existsSync(path.join(HERE, '..', r)));
  if (missing.length > 0) throw new Error(`缺少文件：${missing.join(', ')}`);
  return files.join(', ');
});

let failed = 0;
for (const c of checks) {
  process.stdout.write(`${c.ok ? '✔' : '✖'} ${c.name}${c.ok ? '' : `：${c.detail}`}\n`);
  if (!c.ok) failed += 1;
}
process.stdout.write(`\n${checks.length - failed}/${checks.length} 通过\n`);
process.exitCode = failed === 0 ? 0 : 1;
