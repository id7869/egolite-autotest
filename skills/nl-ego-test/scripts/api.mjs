#!/usr/bin/env node
/**
 * 框架 HTTP API 客户端（零依赖，Node 18+ fetch）。
 *
 * 用法：
 *   node api.mjs health
 *   node api.mjs meta
 *   node api.mjs cases
 *   node api.mjs case <caseId>
 *   node api.mjs session-create [json]
 *   node api.mjs session-get <id>
 *   node api.mjs session-snapshot <id>
 *   node api.mjs session-steps <id> <steps.json>
 *   node api.mjs session-finish <id>
 *   node api.mjs session-cancel <id>
 *   node api.mjs session-resume <id>
 *   node api.mjs session-takeover <id>
 *   node api.mjs session-keep-pages <id> '[labels...]'
 *   node api.mjs session-artifacts <id>
 *   node api.mjs session-plan <id>
 *   node api.mjs promote <caseId> <plan.json> [sessionId]
 *   node api.mjs asset-refs <name> [semantics|datasets]
 *   node api.mjs workspace-scan
 *   node api.mjs workspace-apply [suitePath]
 *
 * 环境变量：NL_EGO_API（默认 http://127.0.0.1:8788）
 */

import fs from 'node:fs';

const BASE = process.env.NL_EGO_API ?? 'http://127.0.0.1:8788';

async function call(method, pathname, body) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    const error = new Error(`HTTP ${res.status}: ${typeof data === 'string' ? data : data?.error?.message ?? text}`);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

function readSteps(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return data.steps ?? data;
}

const [command, ...args] = process.argv.slice(2);

const handlers = {
  health: () => call('GET', '/api/health'),
  meta: () => call('GET', '/api/meta'),
  cases: () => call('GET', '/api/cases'),
  case: () => call('GET', `/api/cases/${encodeURIComponent(args[0])}`),
  'session-create': () => call('POST', '/api/sessions', args[0] ? JSON.parse(args[0]) : {}),
  'session-get': () => call('GET', `/api/sessions/${encodeURIComponent(args[0])}`),
  'session-snapshot': () => call('GET', `/api/sessions/${encodeURIComponent(args[0])}/snapshot`),
  'session-steps': () => call('POST', `/api/sessions/${encodeURIComponent(args[0])}/steps`, { steps: readSteps(args[1]) }),
  'session-finish': () => call('POST', `/api/sessions/${encodeURIComponent(args[0])}/finish`, {}),
  'session-cancel': () => call('POST', `/api/sessions/${encodeURIComponent(args[0])}/cancel`, {}),
  'session-resume': () => call('POST', `/api/sessions/${encodeURIComponent(args[0])}/resume`, {}),
  'session-takeover': () => call('POST', `/api/sessions/${encodeURIComponent(args[0])}/takeover`, {}),
  'session-keep-pages': () => call('POST', `/api/sessions/${encodeURIComponent(args[0])}/keep-pages`, { pages: JSON.parse(args[1] ?? '[]') }),
  'session-artifacts': () => call('GET', `/api/sessions/${encodeURIComponent(args[0])}/artifacts`),
  'session-plan': () => call('GET', `/api/sessions/${encodeURIComponent(args[0])}/plan`),
  promote: () => call('POST', `/api/cases/${encodeURIComponent(args[0])}/promote`, { steps: readSteps(args[1]), ...(args[2] ? { sessionId: args[2] } : {}) }),
  'asset-refs': () => call('GET', `/api/assets/${encodeURIComponent(args[0])}/references?kind=${encodeURIComponent(args[1] ?? 'semantics')}`),
  'workspace-scan': () => call('POST', '/api/workspace/scan', {}),
  'workspace-apply': () => call('POST', '/api/workspace/apply', args[0] ? { suitePath: args[0] } : {}),
};

try {
  const handler = handlers[command];
  if (!handler) {
    process.stderr.write(`未知命令：${command}\n可用：${Object.keys(handlers).join(', ')}\n`);
    process.exit(2);
  }
  const data = await handler();
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
} catch (error) {
  process.stderr.write(`[${error.status ?? 'ERR'}] ${error.message}\n`);
  if (error.data?.issues) process.stderr.write(JSON.stringify(error.data.issues, null, 2) + '\n');
  process.exit(1);
}
