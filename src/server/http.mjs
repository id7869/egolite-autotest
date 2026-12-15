/**
 * 框架 HTTP 服务（方案 §3.1「框架服务 nl-ego：Node 独立进程，仅本机」）。
 *
 * 端点（方案 §7.2）：
 *   GET  /api/health
 *   GET  /api/meta
 *   GET  /api/assets/{name}/references 资产引用扫描（?kind=semantics|datasets）
 *   GET  /api/cases                    列出用例（扫描工作区）
 *   GET  /api/cases/{id}               解析用例 → NLCase + 计划
 *   POST /api/sessions                 建会话 { caseId?, spaceName? }
 *   GET  /api/sessions                 会话列表
 *   GET  /api/sessions/{id}            会话详情
 *   GET  /api/sessions/{id}/snapshot   页面快照
 *   POST /api/sessions/{id}/steps      逐步骤执行 { steps, stopOnFailure?, finish? }
 *   POST /api/sessions/{id}/finish     收尾
 *   POST /api/sessions/{id}/cancel     取消
 *   GET  /api/sessions/{id}/artifacts  产物列表（runs/<id>/ 下的文件）
 *   GET  /api/sessions/{id}/plan       导出可重放计划（录制）
 *   POST /api/workspace/scan           扫描用例集目录
 *   POST /api/workspace/apply          生成套件文件（幂等）
 *   POST /api/cases/{id}/promote       把 StepIR 固化为可重放计划
 *
 * 纪律：
 * - 只绑定 127.0.0.1，无鉴权，不暴露公网；
 * - 请求体上限 1 MiB；
 * - 所有错误返回 { error: { code, message } }，不泄露堆栈。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildPlan } from '../core/plan.mjs';
import { validateSteps, capabilitySummary } from '../core/step-ir.mjs';
import { collectSecrets, collectSecretNames, redactSecrets } from '../core/secrets.mjs';
import { SessionManager, SessionError } from './sessions.mjs';
import { resolveEgoBrowser } from '../ego/session.mjs';

const BODY_LIMIT = 1024 * 1024;
const CASE_SCAN_DIRS = ['测试用例', '用例', 'cases'];

/* ------------------------------- 用例注册表 ------------------------------- */

/**
 * 扫描工作区，建立「用例 id → 路径」索引。
 * id 由相对路径哈希派生（稳定、不暴露绝对路径）。
 */
export function buildCaseRegistry(root) {
  const absRoot = path.resolve(root);
  const cases = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const parent = path.basename(path.dirname(full));
        if (CASE_SCAN_DIRS.includes(parent) || CASE_SCAN_DIRS.includes(path.basename(dir))) {
          const rel = path.relative(absRoot, full).replace(/\\/g, '/');
          const id = `case_${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12)}`;
          cases.push({ id, relPath: rel, absPath: full });
        }
      }
    }
  };
  walk(absRoot, 0);

  const byId = new Map(cases.map((c) => [c.id, c]));
  return {
    root: absRoot,
    list() {
      return cases.map((c) => ({ id: c.id, relPath: c.relPath }));
    },
    get(id) {
      return byId.get(id) ?? null;
    },
  };
}

/* ------------------------------- HTTP 服务 ------------------------------- */

/**
 * @param {object} options
 * @param {string} options.workspaceRoot 用例工作区根
 * @param {string} [options.runsRoot] 产物根
 * @param {Function} [options.runner] 执行器（默认 executeSteps）
 * @param {string} [options.host] 默认 127.0.0.1
 * @param {number} [options.port] 默认 8788
 */
export function createFrameworkServer(options = {}) {
  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
  const runsRoot = path.resolve(options.runsRoot ?? path.join(workspaceRoot, 'runs'));
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 8788;

  // runner 延迟注入：默认懒加载 executeSteps（避免测试时加载 ego 依赖）
  let runner = options.runner ?? null;
  const getRunner = async () => {
    if (!runner) {
      const mod = await import('../ego/execute.mjs');
      runner = mod.executeSteps;
    }
    return runner;
  };

  let registry = buildCaseRegistry(workspaceRoot);
  const sessions = new SessionManager({
    runsRoot,
    runner: async (steps, opts) => (await getRunner())(steps, opts),
  });

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    try {
      // 仅本机服务：校验 Host（防 DNS rebinding）与 Origin（防本机 CSRF）
      const hostName = String(req.headers.host ?? '').split(':')[0].replace(/^\[|\]$/g, '').toLowerCase();
      if (hostName && !['127.0.0.1', 'localhost', '::1'].includes(hostName)) {
        throw Object.assign(new Error(`不接受的 Host：${req.headers.host}`), { code: 'HOST_FORBIDDEN', httpStatus: 403 });
      }
      const origin = req.headers.origin;
      if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)) {
        throw Object.assign(new Error(`不接受的 Origin：${origin}`), { code: 'ORIGIN_FORBIDDEN', httpStatus: 403 });
      }
      if (['POST', 'PUT', 'PATCH'].includes(req.method ?? '')) {
        const ct = String(req.headers['content-type'] ?? '');
        const hasBody = Number(req.headers['content-length'] ?? 0) > 0
          || String(req.headers['transfer-encoding'] ?? '').toLowerCase().includes('chunked');
        // 只有带 body 的写请求才强制 JSON（finish/cancel 等空 body 端点无需 Content-Type）
        if (hasBody && !ct.toLowerCase().includes('application/json')) {
          throw Object.assign(new Error('写操作必须使用 application/json'), { code: 'UNSUPPORTED_MEDIA_TYPE', httpStatus: 415 });
        }
      }
      const url = new URL(req.url ?? '/', `http://${host}`);
      const route = matchRoute(req.method ?? 'GET', url.pathname);
      if (!route) return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `未知端点：${req.method} ${url.pathname}` } });

      const body = ['POST', 'PUT', 'PATCH'].includes(req.method ?? '') ? await readJsonBody(req) : {};
      const ctx = {
        workspaceRoot,
        runsRoot,
        get registry() { return registry; },
        sessions,
        getRunner,
        rescan: () => {
          registry = buildCaseRegistry(workspaceRoot);
          return registry;
        },
      };
      const result = await route.handler({ ...ctx, params: route.params, query: url.searchParams, body });
      if (result?.__raw) {
        res.writeHead(result.status, result.headers ?? {});
        res.end(result.body);
      } else {
        sendJson(res, result?.status ?? 200, result?.body ?? result);
      }
    } catch (error) {
      const status = error?.httpStatus ?? (error instanceof SessionError ? statusOf(error.code) : 500);
      sendJson(res, status, { error: { code: error?.code ?? 'INTERNAL', message: String(error?.message ?? error) } }, () => {
        if (error?.destroyRequest) req.destroy();
      });
    } finally {
      void startedAt;
    }
  });

  return {
    server,
    sessions,
    get registry() { return registry; },
    listen() {
      return new Promise((resolve) => {
        server.listen(port, host, () => resolve({ host, port: server.address().port, url: `http://${host}:${server.address().port}` }));
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function statusOf(code) {
  switch (code) {
    case 'SESSION_NOT_FOUND':
    case 'CASE_NOT_FOUND':
    case 'NOT_FOUND':
      return 404;
    case 'SESSION_CLOSED':
      return 409;
    case 'SESSION_INVALID':
    case 'STEPS_INVALID':
      return 422;
    case 'SESSION_LIMIT':
      return 429;
    default:
      return 400;
  }
}

/* ------------------------------- 路由 ------------------------------- */

function matchRoute(method, pathname) {
  const routes = [
    ['GET', /^\/api\/health$/, health],
    ['GET', /^\/api\/meta$/, meta],
    ['GET', /^\/api\/assets\/([^/]+)\/references$/, assetReferences],
    ['GET', /^\/api\/cases$/, listCases],
    ['GET', /^\/api\/cases\/([^/]+)$/, getCase],
    ['POST', /^\/api\/cases\/([^/]+)\/promote$/, promoteCase],
    ['GET', /^\/api\/sessions$/, listSessions],
    ['POST', /^\/api\/sessions$/, createSession],
    ['GET', /^\/api\/sessions\/([^/]+)$/, getSession],
    ['GET', /^\/api\/sessions\/([^/]+)\/snapshot$/, sessionSnapshot],
    ['POST', /^\/api\/sessions\/([^/]+)\/steps$/, sessionSteps],
    ['POST', /^\/api\/sessions\/([^/]+)\/finish$/, sessionFinish],
    ['POST', /^\/api\/sessions\/([^/]+)\/cancel$/, sessionCancel],
    ['POST', /^\/api\/sessions\/([^/]+)\/resume$/, sessionResume],
    ['POST', /^\/api\/sessions\/([^/]+)\/takeover$/, sessionTakeover],
    ['POST', /^\/api\/sessions\/([^/]+)\/keep-pages$/, sessionKeepPages],
    ['GET', /^\/api\/sessions\/([^/]+)\/artifacts$/, sessionArtifacts],
    ['GET', /^\/api\/sessions\/([^/]+)\/plan$/, sessionPlan],
    ['POST', /^\/api\/workspace\/scan$/, workspaceScan],
    ['POST', /^\/api\/workspace\/apply$/, workspaceApply],
  ];
  for (const [m, re, handler] of routes) {
    if (m !== method) continue;
    const hit = pathname.match(re);
    if (hit) {
      // 非法百分号转义不能变成 500：显式拒绝路径
      let params;
      try {
        params = hit.slice(1).map(decodeURIComponent);
      } catch {
        throw Object.assign(new Error('路径参数不是合法的 URL 编码'), { code: 'INVALID_PATH', httpStatus: 400 });
      }
      return { handler, params };
    }
  }
  return null;
}

async function health() {
  const egoExe = resolveEgoBrowser();
  return {
    body: {
      ok: true,
      time: new Date().toISOString(),
      ego: { available: Boolean(egoExe), exe: egoExe ?? null },
    },
  };
}

async function meta() {
  const caps = capabilitySummary();
  return {
    body: {
      app: { name: 'nl-ego-test' },
      capabilities: {
        actions: caps.actions,
        assertions: caps.assertions,
        actionsByGroup: caps.actionsByGroup,
      },
      ego: { exe: resolveEgoBrowser() ?? null },
    },
  };
}

async function assetReferences({ workspaceRoot, params, query }) {
  const { findAssetReferences } = await import('../assets/scan.mjs');
  const kind = query.get('kind') === 'datasets' ? 'datasets' : 'semantics';
  return { body: findAssetReferences(workspaceRoot, params[0], kind) };
}

async function listCases({ rescan }) {
  // rescan() 返回最新 registry；不要用请求开始时求值的 registry 快照
  const fresh = rescan();
  return { body: { cases: fresh.list(), root: fresh.root } };
}

async function getCase({ registry, params, query, workspaceRoot }) {
  const entry = registry.get(params[0]);
  if (!entry) throw new SessionError('CASE_NOT_FOUND', `用例不存在：${params[0]}`);
  const plan = buildPlan(entry.absPath, undefined, { workspaceRoot });
  if (query.get('plan') === '0') {
    return { body: { id: entry.id, relPath: entry.relPath, case: plan.case, expectations: plan.expectations } };
  }
  return { body: { id: entry.id, relPath: entry.relPath, ...plan } };
}

/** 是否含任何非空字面量字符串（排除 {{...}} 引用/URL/定位字段），用于提示凭据可能未脱敏 */
function hasValueSteps(steps) {
  const STRUCTURAL = new Set(['id', 'action', 'intent', 'url', 'pattern', 'key', 'selector', 'text', 'role', 'name', 'testId', 'href', 'expression', 'eventType', 'expected', 'kind', 'property', 'phrase', 'media', 'timezoneId', 'locale', 'userAgent', 'permission', 'setting', 'origin', 'policy', 'scope', 'root', 'current', 'saveAs', 'path', 'dir', 'reason', 'description', 'dateTime', 'coordinate', 'nameContains', 'hasText']);
  let found = false;
  const visit = (node, key) => {
    if (found || node === null || node === undefined) return;
    if (typeof node === 'string') {
      if (node.length === 0 || key && STRUCTURAL.has(key)) return;
      if (/\{\{.*\}\}/.test(node)) return;
      found = true;
      return;
    }
    if (Array.isArray(node)) { node.forEach((v) => visit(v, key)); return; }
    if (typeof node === 'object') for (const [k, v] of Object.entries(node)) visit(v, k);
  };
  (Array.isArray(steps) ? steps : []).forEach((s) => visit(s, null));
  return found;
}

async function promoteCase({ registry, params, body, sessions }) {
  const entry = registry.get(params[0]);
  if (!entry) throw new SessionError('CASE_NOT_FOUND', `用例不存在：${params[0]}`);
  const steps = body?.steps;
  const check = validateSteps(steps);
  if (!check.ok) {
    return { status: 422, body: { error: { code: 'STEPS_INVALID', message: 'StepIR 校验失败' }, issues: check.issues } };
  }
  // 固化前脱敏：secrets 来源优先级 body.secrets > sessionId 会话内存 secrets > secretsFile。
  let sessionSecrets = {};
  if (body?.sessionId) {
    const session = sessions.get(body.sessionId);
    sessionSecrets = session?.options?.secrets ?? {};
  }
  const secrets = collectSecrets({ ...sessionSecrets, ...(body?.secrets ?? {}) }, { file: body?.secretsFile });
  const safeSteps = Object.keys(secrets).length > 0 ? redactSecrets(steps, secrets) : steps;
  const unresolvedSecrets = collectSecretNames(safeSteps);
  const plaintextRisk = Object.keys(secrets).length === 0 && hasValueSteps(safeSteps);
  // 固化到用例同目录：<case>.plan.json（可重放计划）
  const planPath = entry.absPath.replace(/\.md$/i, '.plan.json');
  const plan = {
    version: 'nl-ego-plan/1',
    caseId: entry.id,
    casePath: entry.relPath,
    name: body?.name ?? path.basename(entry.absPath, '.md'),
    generatedAt: new Date().toISOString(),
    // 计划元数据：便于重放前检查环境/定位/缺陷
    ...(body?.meta ? { meta: body.meta } : {}),
    steps: safeSteps,
  };
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');
  return {
    body: {
      ok: true,
      planPath,
      caseId: entry.id,
      ...(unresolvedSecrets.length > 0 ? { secretRefs: unresolvedSecrets, note: '计划保留 {{secret:NAME}} 引用；重放时需提供 NL_EGO_SECRET_*' } : {}),
      ...(plaintextRisk ? { warning: '未提供 secrets/sessionId：若步骤含已解析凭据，计划文件可能落明文' } : {}),
    },
  };
}

async function createSession({ sessions, registry, body, workspaceRoot }) {
  // 支持 caseId（方案 §7.2）或 casePath
  let casePath = body?.casePath ?? null;
  let expectations = [];
  let absPath = null;
  if (!casePath && body?.caseId) {
    const entry = registry.get(body.caseId);
    if (!entry) throw new SessionError('CASE_NOT_FOUND', `用例不存在：${body.caseId}`);
    casePath = entry.relPath;
    absPath = entry.absPath;
  } else if (casePath) {
    absPath = path.isAbsolute(casePath) ? casePath : path.resolve(workspaceRoot, casePath);
    // 边界：默认只允许工作区内的用例文件（防止读取任意本机 .md）
    const rel = path.relative(workspaceRoot, absPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      if (body?.allowExternalCasePath !== true) {
        throw Object.assign(new Error(`casePath 超出工作区：${casePath}`), { code: 'CASE_OUTSIDE_WORKSPACE', httpStatus: 403 });
      }
    }
    // 显式 casePath 必须存在（ad-hoc 会话请用 allowAdHoc:true 明确声明）
    if (!fs.existsSync(absPath) && body?.allowAdHoc !== true) {
      throw new SessionError('CASE_NOT_FOUND', `用例不存在：${casePath}`);
    }
  }
  // 无论 caseId 还是 casePath，都从用例解析预期结果（覆盖率追踪依赖）
  if (absPath) {
    try {
      if (fs.existsSync(absPath)) {
        const plan = buildPlan(absPath, undefined, { workspaceRoot });
        expectations = plan.expectations ?? [];
      }
    } catch {}
  }
  const created = sessions.create({
    casePath,
    spaceName: body?.spaceName ?? null,
    options: body?.options ?? {},
    expectations,
  });
  // 方案 §7.2：建会话响应要返回真实 spaceId/page → 立即初始化 Space
  const view = await sessions.start(created.id);
  return { status: 201, body: view };
}

async function listSessions({ sessions }) {
  return { body: { sessions: sessions.list() } };
}

async function getSession({ sessions, params }) {
  return { body: sessions.view(sessions.get(params[0])) };
}

async function sessionSnapshot({ sessions, params }) {
  return { body: await sessions.snapshot(params[0]) };
}

async function sessionSteps({ sessions, params, body }) {
  const steps = body?.steps;
  // 依赖引用：同批 + 会话已提交步骤（含因 stopOnFailure 未执行的）都算已知
  const session = sessions.get(params[0]);
  const knownIds = [...new Set([...(session.steps ?? []).map((s) => s.id), ...(session.submittedSteps ?? []).map((s) => s.id)])];
  const check = validateSteps(steps, { knownIds });
  if (!check.ok) {
    return { status: 422, body: { error: { code: 'STEPS_INVALID', message: 'StepIR 校验失败' }, issues: check.issues } };
  }
  const view = await sessions.addSteps(params[0], steps, {
    stopOnFailure: body?.stopOnFailure !== false,
    finish: body?.finish === true,
  });
  return { body: view };
}

async function sessionFinish({ sessions, params }) {
  return { body: await sessions.finishSession(params[0]) };
}

async function sessionCancel({ sessions, params }) {
  return { body: await sessions.cancel(params[0]) };
}

async function sessionResume({ sessions, params }) {
  return { body: await sessions.resume(params[0]) };
}

async function sessionTakeover({ sessions, params }) {
  return { body: await sessions.takeover(params[0]) };
}

async function sessionKeepPages({ sessions, params, body }) {
  return { body: await sessions.setKeepPages(params[0], body?.pages ?? []) };
}

async function sessionPlan({ sessions, params, query }) {
  const plan = sessions.exportPlan(params[0], { name: query.get('name') ?? undefined });
  return { body: plan };
}

async function workspaceScan({ workspaceRoot }) {
  const { scanWorkspace } = await import('../core/workspace.mjs');
  return { body: scanWorkspace(workspaceRoot) };
}

async function workspaceApply({ workspaceRoot, body }) {
  const { applyWorkspace } = await import('../core/workspace.mjs');
  const result = applyWorkspace(workspaceRoot, { suitePath: body?.suitePath, name: body?.name });
  return {
    body: {
      path: result.path,
      changed: result.changed,
      tests: result.suite.tests.length,
      skipped: result.skipped,
    },
  };
}

async function sessionArtifacts({ sessions, params }) {
  const session = sessions.get(params[0]);
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const stat = fs.statSync(full);
        files.push({
          path: path.relative(session.dir, full).replace(/\\/g, '/'),
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
    }
  };
  walk(session.dir);
  return { body: { sessionId: session.id, dir: session.dir, files } };
}

/* ------------------------------- 工具 ------------------------------- */

function sendJson(res, status, body, onDone) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text, onDone);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        // 先回 413 JSON，再断开连接（不能直接 destroy 让客户端只看到 ECONNRESET）
        reject(Object.assign(new Error('请求体超过 1 MiB'), { code: 'BODY_TOO_LARGE', httpStatus: 413, destroyRequest: true }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(Object.assign(new Error(`JSON 解析失败：${error.message}`), { code: 'INVALID_JSON', httpStatus: 400 }));
      }
    });
    req.on('error', reject);
  });
}
