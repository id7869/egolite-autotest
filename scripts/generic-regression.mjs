#!/usr/bin/env node
/**
 * 通用能力回归：起本地站点 → 跑 generic-plan → 汇总。
 *
 * 验证框架的通用能力（不依赖任何业务系统）：
 *   定位族 / 交互 / 键盘鼠标 / 等待 / 对话框 / 上传 / 表格 / 仿真 / 存储 / 断言
 *
 * 运行：node scripts/generic-regression.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeSteps } from '../src/ego/execute.mjs';
import { startFixtureSite } from './lib/fixture-site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SITE = path.join(ROOT, 'tests', 'fixtures', 'site');
const PLAN = path.join(ROOT, 'tests', 'fixtures', 'generic-plan.json');
// 未指定端口时用系统分配的空闲端口，避免与本地/CI 其它任务抢 4183
const REQUESTED_PORT = process.env.NL_TEST_PORT ? Number(process.env.NL_TEST_PORT) : 0;

async function startServer(port) {
  // 零依赖静态站点（替代 python -m http.server，跨平台不依赖 Python）
  return startFixtureSite({ root: SITE, port });
}

async function waitForServer(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // 继续等
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`站点未就绪：${url}`);
}

// 若站点已就绪（例如 CI 上层已启动），复用而不重复启动
async function isUp(url) {
  try { const res = await fetch(url); return res.ok; } catch { return false; }
}

let server = null;
let siteBase = REQUESTED_PORT ? `http://127.0.0.1:${REQUESTED_PORT}` : null;
if (siteBase && (await isUp(`${siteBase}/app.html`))) {
  // 复用上层已启动的站点
} else {
  try {
    server = await startServer(REQUESTED_PORT);
  } catch {
    // 指定端口已被占用（如父进程站点暂不可达）时退回系统分配端口
    server = await startServer(0);
  }
  siteBase = server.url;
}
const PORT = new URL(siteBase).port;
try {
  await waitForServer(`${siteBase}/app.html`);
  const plan = JSON.parse(fs.readFileSync(PLAN, 'utf8'));
  // 把计划里的端口替换为实际端口；附加缓存穿透参数（浏览器可能缓存旧 HTML）
  const stamp = Date.now().toString(36);
  const steps = JSON.parse(
    JSON.stringify(plan.steps)
      .replaceAll(':4183', `:${PORT}`)
      .replaceAll('app.html?nlrun=1', `app.html?nlrun=${stamp}`),
  );
  const result = await executeSteps(steps, {
    evidenceScreenshot: false, spaceName: plan.spaceName ?? 'generic-regression' });

  const data = result.data ?? {};
  const list = data.steps ?? [];
  // soft-failed 是「预期的软断言失败」，不算回归失败
  const failed = list.filter((s) => s.status !== 'passed' && s.status !== 'soft-failed');
  const softFailed = list.filter((s) => s.status === 'soft-failed');
  const degraded = list.filter((s) => s.degraded);

  console.log(`\n通用能力回归：${list.length} 步，通过 ${list.length - failed.length - softFailed.length}，失败 ${failed.length}，软失败 ${softFailed.length}，降级 ${degraded.length}`);
  for (const s of failed) {
    console.log(`  FAIL ${s.id} ${s.action} [${s.error?.category}] ${String(s.error?.message).slice(0, 160)}`);
  }
  for (const s of softFailed) {
    console.log(`  SOFT ${s.id} ${s.action}（预期内，不中断）`);
  }
  for (const s of degraded) {
    console.log(`  DEGRADED ${s.id} ${s.action} → ${s.degraded.fallback}（${s.degraded.hint}）`);
  }
  if (failed.length > 0) process.exitCode = 1;
} finally {
  if (server) await server.close();
}
