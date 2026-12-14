#!/usr/bin/env node
/**
 * 本地 CI 门禁（与 .github/workflows/ci.yml 对应）。
 *
 * 用法：node scripts/ci-check.mjs [--with-ego]
 * - 默认：单测 + 计划/校验 + skill 自检（不需要 ego）
 * - --with-ego：额外跑通用能力回归与进阶套件（需要本机 ego lite + 本地站点）
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const withEgo = process.argv.includes('--with-ego');

function run(label, command, args, options = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command.endsWith('.cmd') ? true : false,
    ...options,
  });
  const ok = result.status === 0;
  console.log(`${ok ? '✔' : '✖'} ${label} (${Date.now() - started} ms)`);
  return ok;
}

let ok = true;

ok = run('单测', process.execPath, ['--test', 'tests/core.test.mjs', 'tests/parser.test.mjs', 'tests/mechanism.test.mjs', 'tests/visual-parallel.test.mjs', 'tests/server.test.mjs']) && ok;

ok = run('能力矩阵', process.execPath, ['src/cli.mjs', 'capabilities']) && ok;

ok = run('skill 自检', process.execPath, ['skills/nl-ego-test/scripts/verify.mjs']) && ok;

ok = run('step-ir 文档一致', process.execPath, ['scripts/gen-skill-reference.mjs', '--check']) && ok;

if (withEgo) {
  // 动态端口：避免与本地/CI 其它任务抢 4183（门禁可重复性）
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
  const base = `http://127.0.0.1:${port}`;
  const site = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: path.join(ROOT, 'tests', 'fixtures', 'site'),
    stdio: 'ignore',
    shell: false,
  });
  const env = { ...process.env, NL_TEST_PORT: String(port), NL_TEST_BASE: base };
  try {
    const deadline = Date.now() + 10000;
    let up = false;
    while (Date.now() < deadline) {
      try { const res = await fetch(`${base}/app.html`); if (res.ok) { up = true; break; } } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!up) { console.log('✖ 本地夹具站点未就绪'); ok = false; }
    else {
      ok = run('通用能力回归', process.execPath, ['scripts/generic-regression.mjs'], { env }) && ok;
      ok = run('进阶套件', process.execPath, ['src/cli.mjs', 'suite', 'tests/fixtures/suite-advanced.json', '--concurrency', '2'], { env }) && ok;
    }
  } finally {
    site.kill();
  }
} else {
  console.log('… 跳过 ego 相关回归（加 --with-ego 启用）');
}

process.exit(ok ? 0 : 1);
