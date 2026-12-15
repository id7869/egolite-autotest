#!/usr/bin/env node
/**
 * 本地 CI 门禁（与 .github/workflows/ci.yml 对应）。
 *
 * 用法：node scripts/ci-check.mjs [--with-ego]
 * - 默认：单测 + 能力矩阵 + 用例解析/计划校验 + skill 自检 + step-ir 一致性（不需要 ego）
 * - --with-ego：额外跑通用能力回归与进阶套件（需要本机 ego lite；本地站点由框架自带，不依赖 Python）
 *
 * 注意：子进程必须用异步 spawn（不能用 spawnSync）——门禁进程内同时托管夹具站点，
 * 同步等待会阻塞事件循环，子进程的 HTTP 请求将永远得不到响应（实测 goto 超时）。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtureSite } from './lib/fixture-site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const withEgo = process.argv.includes('--with-ego');

function run(label, command, args, options = {}) {
  const started = Date.now();
  const capture = options.stdio === 'pipe';
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...options.env },
      stdio: options.stdio ?? 'inherit',
      shell: process.platform === 'win32' && command.endsWith('.cmd'),
    });
    let output = '';
    if (capture) {
      child.stdout.on('data', (d) => { output += d; });
      child.stderr.on('data', (d) => { output += d; });
    }
    child.on('error', (error) => {
      console.log(`✖ ${label}（无法启动：${error.message}）`);
      resolve(false);
    });
    child.on('close', (code) => {
      const ok = code === 0;
      // 捕获模式（JSON 输出）失败时打印末尾输出，便于定位；成功时保持安静
      if (!ok && capture) {
        const tail = output.trim().split('\n').slice(-20).join('\n');
        if (tail) console.log(tail);
      }
      console.log(`${ok ? '✔' : '✖'} ${label} (${Date.now() - started} ms)`);
      resolve(ok);
    });
  });
}

let ok = true;

ok = (await run('单测', process.execPath, ['--test', 'tests/*.test.mjs'])) && ok;

ok = (await run('能力矩阵', process.execPath, ['src/cli.mjs', 'capabilities'], { stdio: 'pipe' })) && ok;

ok = (await run('用例解析', process.execPath,
  ['src/cli.mjs', 'plan', 'tests/fixtures/suite/业务中台/资信中心/资信开户/测试用例/demo.md', '--json'],
  { stdio: 'pipe' })) && ok;

ok = (await run('计划校验', process.execPath, ['src/cli.mjs', 'validate', 'tests/fixtures/generic-plan.json'], { stdio: 'pipe' })) && ok;

ok = (await run('skill 自检', process.execPath, ['skills/nl-ego-test/scripts/verify.mjs'])) && ok;

ok = (await run('step-ir 文档一致', process.execPath, ['scripts/gen-skill-reference.mjs', '--check'])) && ok;

if (withEgo) {
  // 端口 0：由系统分配空闲端口，避免与本地/CI 其它任务抢 4183（门禁可重复性）
  // 零依赖静态站点（替代 python -m http.server，跨平台不依赖 Python）
  const site = await startFixtureSite({ root: path.join(ROOT, 'tests', 'fixtures', 'site'), port: 0 });
  const env = { NL_TEST_PORT: String(site.port), NL_TEST_BASE: site.url };
  try {
    let up = false;
    try { const res = await fetch(`${site.url}/app.html`); up = res.ok; } catch {}
    if (!up) { console.log('✖ 本地夹具站点未就绪'); ok = false; }
    else {
      ok = (await run('通用能力回归', process.execPath, ['scripts/generic-regression.mjs'], { env })) && ok;
      ok = (await run('原生能力回归', process.execPath, ['scripts/native-regression.mjs'], { env })) && ok;
      ok = (await run('进阶套件', process.execPath,
        ['src/cli.mjs', 'suite', 'tests/fixtures/suite-advanced.json', '--concurrency', '2'], { env })) && ok;
    }
  } finally {
    await site.close();
  }
} else {
  console.log('… 跳过 ego 相关回归（加 --with-ego 启用）');
}

process.exit(ok ? 0 : 1);
