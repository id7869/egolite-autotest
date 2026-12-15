#!/usr/bin/env node
/**
 * 生成 skill 的 StepIR 参考文档（从框架契约自动派生，避免文档漂移）。
 *
 * 用法：node scripts/gen-skill-reference.mjs [--check]
 * - 默认生成文档；`--check` 只校验不一致（exit 1），不写文件。
 * - `NL_STEP_IR_FILE` 可覆盖输出路径（测试用）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS, ACTION_GROUPS } from '../src/core/actions.mjs';
import { ASSERTIONS, ASSERTION_GROUPS } from '../src/core/assertions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(
  process.env.NL_STEP_IR_FILE ?? path.join(HERE, '..', 'skills', 'nl-ego-test', 'references', 'step-ir.md'),
);

const lines = [];
lines.push('# StepIR 参考');
lines.push('');
lines.push('> 本文件由 `node scripts/gen-skill-reference.mjs` 从 `src/core/actions.mjs` 与 `src/core/assertions.mjs` 生成，请勿手改。');
lines.push('');
lines.push(`动作 **${Object.keys(ACTIONS).length}** 个 · 断言 **${Object.keys(ASSERTIONS).length}** 个。`);
lines.push('');

lines.push('## 动作');
lines.push('');
const byGroup = {};
for (const [name, meta] of Object.entries(ACTIONS)) (byGroup[meta.group] ??= []).push({ name, ...meta });
for (const [group, items] of Object.entries(byGroup)) {
  lines.push(`### ${ACTION_GROUPS[group] ?? group}（${group}）`);
  lines.push('');
  lines.push('| 动作 | 必填 | 可选 | ego 承载 |');
  lines.push('|---|---|---|---|');
  for (const item of items) {
    lines.push(`| \`${item.name}\` | ${item.requires.join(', ') || '—'} | ${item.optional?.join(', ') || '—'} | \`${item.ego}\` |`);
  }
  lines.push('');
}

lines.push('## 步骤级字段与行为');
lines.push('');
lines.push('| 字段 | 作用 |');
lines.push('|---|---|');
lines.push('| `soft: true` | 软断言：失败不中断后续步骤；默认仍让用例判失败，`strictSoft:false` 可仅记录 |');
lines.push('| `blocked` | 依赖未通过的步骤判 blocked；blocked 恒判未通过，不受 `strictSoft:false` 放宽 |');
lines.push('| `dependsOn: ["s1"]` | 依赖同批前序或会话历史步骤；未执行/未通过 → blocked（未知 id 在校验期报 `STEP_DEPENDENCY_UNKNOWN`） |');
lines.push('| `expectation: 0\|"文本"` | 断言步骤关联用例预期结果，用于报告覆盖率（仅 assert 步骤） |');
lines.push('| `verify` | 交互效果判定与自动升级 R0→R3；不写时点击类动作使用默认效果探针（DOM/URL/网络/目标状态） |');
lines.push('| `allowNoEffect: true` | 显式允许点击后无任何可观测效果（默认会判 `ACTION_NO_EFFECT`） |');
lines.push('| `timeoutMs` / `ms` | 数字且非负；断言默认 5s、导航 20s |');
lines.push('');
lines.push('> `mockRoute` / `blockURLs` 使用页面内 fetch/XHR shim（+ Network 静态资源阻断），启用后**可以继续导航/await fetch**，不会挂死。');
lines.push('> `waitForPopup` 建议「先 click 再等待」；`paste` 在剪贴板不可用时降级 `insertText` 并标记 degraded；`setPermission` 在 ego 0.6.4.33 不可用，会报 `CAPABILITY_UNAVAILABLE`。');
lines.push('> 页面别名（`newPage` 的 `label`）会随会话持久化，跨批次 `switchPage` 仍可用；`visible:false` 等价于隐藏断言。');
lines.push('> 点击默认效果探针只看 DOM/URL/目标状态/原生对话框/新页签（不看网络总量），可用 `effectWindowMs` 调整窗口；确实无效果时可写 `allowNoEffect:true`。');
lines.push('> `screenshot` 支持 `timeoutMs`（默认 5s）；ego 窗口不可见时快速降级，且同一批次后续截图直接降级。CI 可用 `--no-evidence-screenshot` 关闭失败取证截图。');
lines.push('');
lines.push('## 断言');
lines.push('');

lines.push('');
lines.push('统一通过 `{ "action": "assert", "assert": { "kind": ..., "expected": ... } }` 使用。');
lines.push('');
const aByGroup = {};
for (const [name, meta] of Object.entries(ASSERTIONS)) (aByGroup[meta.group] ??= []).push({ name, ...meta });
for (const [group, items] of Object.entries(aByGroup)) {
  lines.push(`### ${ASSERTION_GROUPS[group] ?? group}（${group}）`);
  lines.push('');
  lines.push('| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |');
  lines.push('|---|---|---|---|---|');
  for (const item of items) {
    lines.push(`| \`${item.name}\` | ${item.target ? '是' : '否'} | ${item.expected} | ${item.required?.join(', ') || '—'} | ${item.optional?.join(', ') || '—'} |`);
  }
  lines.push('');
}

lines.push('## 定位族');
lines.push('');
lines.push('| by | 说明 | 示例 |');
lines.push('|---|---|---|');
lines.push('| `role` | 无障碍角色 + 名称 | `{ "by": "role", "role": "button", "name": "登录" }` |');
lines.push('| `testid` | data-testid | `{ "by": "testid", "testId": "submit" }` |');
lines.push('| `label` | 表单标签 / aria-label | `{ "by": "label", "text": "用户名" }` |');
lines.push('| `placeholder` | 占位符 | `{ "by": "placeholder", "text": "请输入密码" }` |');
lines.push('| `text` | 可见文本 | `{ "by": "text", "text": "提交", "exact": true }` |');
lines.push('| `alt` / `title` | 属性 | `{ "by": "alt", "text": "logo" }` |');
lines.push('| `css` | CSS 选择器 | `{ "by": "css", "selector": "#submit" }` |');
lines.push('| `xpath` | XPath | `{ "by": "xpath", "selector": "//button" }` |');
lines.push('| `href` | 链接地址 | `{ "by": "href", "href": "/docs" }` |');
lines.push('| `row` | 表格行内 | `{ "by": "row", "table": "#grid", "keyColumn": 0, "key": "缺省账户", "actionBy": "css", "selector": "td:nth-child(2)" }` |');
lines.push('| `candidates` | 多候选（按序尝试） | `{ "candidates": [ { "by": "role", ... }, { "by": "css", ... } ] }` |');
lines.push('');

lines.push('## 交互升级');
lines.push('');
lines.push('当步骤带 `verify` 且动作未生效时，框架自动升级：');
lines.push('');
lines.push('```');
lines.push('R0 语义定位 + DOM 动作');
lines.push('R1 语义定位 + 真实鼠标事件（坐标）');
lines.push('R2 可交互祖先/子元素');
lines.push('R3 键盘（focus + Enter）');
lines.push('```');
lines.push('');
lines.push('`verify` 写法：');
lines.push('');
lines.push('```json');
lines.push('{ "verify": { "kind": "selector", "target": { "by": "css", "selector": "#result" } } }');
lines.push('{ "verify": { "kind": "text", "target": { "by": "css", "selector": "#status" }, "text": "成功" } }');
lines.push('{ "verify": { "kind": "value", "target": { "by": "css", "selector": "#name" }, "value": "张三" } }');
lines.push('{ "verify": { "kind": "url", "text": "/home" } }');
lines.push('{ "verify": { "kind": "predicate", "expression": "() => window.ready === true" } }');
lines.push('```');
lines.push('');

const content = lines.join('\n');

/** 统一换行为 LF：`.gitattributes` 生效前的旧克隆、编辑器保存的 CRLF 都不应误报不一致 */
function normalizeEol(text) {
  return text.replace(/\r\n?/g, '\n');
}

if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (normalizeEol(current) !== normalizeEol(content)) {
    process.stderr.write(`✖ ${OUT} 与生成器不一致，请运行 node scripts/gen-skill-reference.mjs\n`);
    process.exit(1);
  }
  process.stdout.write(`✔ ${OUT} 与生成器一致\n`);
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, content, 'utf8');
  process.stdout.write(`已生成 ${OUT}\n`);
}
