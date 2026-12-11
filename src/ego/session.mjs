/**
 * ego 会话：封装官方 CLI 的调用协议。
 *
 * 只做三件事，全部走官方原生能力，不魔改：
 * 1. 定位 ego-browser 可执行文件（可用 EGO_BROWSER_EXE 覆盖）；
 * 2. spawn 执行脚本（stdin 传脚本，捕获 stdout/stderr/exit code）；
 * 3. 提供固定入口模板，规避已知协议坑：
 *    - stdin 默认按 CJS 解析 → 入口用 `async IIFE` 或含 import；
 *    - 输出走 stderr → 结果写文件；
 *    - env 不转发 → 参数写文件。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CANDIDATES = [
  'C:/Program Files/Citro Labs/ego lite/Application/Current/ego-browser.exe',
  'C:/Program Files/Citro Labs/ego lite/Application/0.6.4.33/ego-browser.exe',
  '/Applications/ego lite.app/Contents/MacOS/ego-browser',
];

/** 定位 ego-browser 可执行文件 */
export function resolveEgoBrowser(explicit) {
  const candidates = [explicit, process.env.EGO_BROWSER_EXE, ...DEFAULT_CANDIDATES].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      // 继续
    }
  }
  return null;
}

export class EgoSessionError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'EgoSessionError';
    Object.assign(this, details);
  }
}

/**
 * 执行一段 ego 脚本。
 * @param {string} script 脚本体（必须自包含；顶层 await 需包在 async IIFE 或含 import）
 * @param {{exe?:string, timeoutMs?:number, cwd?:string}} [options]
 * @returns {Promise<{exitCode:number, stdout:string, stderr:string}>}
 */
export function runEgoScript(script, options = {}) {
  const exe = resolveEgoBrowser(options.exe);
  if (!exe) {
    throw new EgoSessionError('未找到 ego-browser 可执行文件（可用 EGO_BROWSER_EXE 指定）');
  }
  const timeoutMs = options.timeoutMs ?? 180_000;
  const signal = options.signal;

  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['nodejs'], { shell: false, cwd: options.cwd });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new EgoSessionError(`ego 脚本超时（${timeoutMs}ms）`, { stdout, stderr }));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      reject(new EgoSessionError('执行已取消（abort）', { stdout, stderr, aborted: true }));
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new EgoSessionError(`无法启动 ego-browser：${err.message}`, { stdout, stderr }));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener?.('abort', onAbort);
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });
    child.stdin.end(script, 'utf8');
  });
}

/**
 * 生成固定入口脚本：把「任务模块路径 + 输入文件路径 + 输出文件路径」拼成自包含脚本。
 * 入口用 async IIFE 规避 CJS 默认解析（顶层 await 会报 SyntaxError）。
 */
export function buildEntryScript({ modulePath, inputPath, outputPath }) {
  const toUrl = (p) => 'file:///' + path.resolve(p).replace(/\\/g, '/');
  return `
(async () => {
  const fs = await import('node:fs/promises');
  const mod = await import(${JSON.stringify(toUrl(modulePath))});
  const input = JSON.parse(await fs.readFile(${JSON.stringify(path.resolve(inputPath))}, 'utf8'));
  let result;
  try {
    result = { ok: true, data: await mod.run(input) };
  } catch (error) {
    result = {
      ok: false,
      error: {
        name: error && error.name,
        code: error && (error.error_code || error.code),
        message: String(error && error.message || error),
        stack: error && error.stack ? String(error.stack).split('\\n').slice(0, 8).join('\\n') : null,
      },
    };
  }
  await fs.writeFile(${JSON.stringify(path.resolve(outputPath))}, JSON.stringify(result, null, 2), 'utf8');
  if (!result.ok) process.exitCode = 1;
})();
`.trim();
}

/** 创建临时工作目录（每次运行一个，调用方负责清理） */
export function makeRunDir(prefix = 'nl-ego-run-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
