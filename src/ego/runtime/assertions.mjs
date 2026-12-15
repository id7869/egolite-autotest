/**
 * 通用断言执行（运行时侧）。
 *
 * 所有断言按 Web-First 语义：轮询直到满足或超时；失败抛 AssertionError（含 expected/actual）。
 * 与前端无关：取值统一走 evaluate / page 原生 API。
 */

import { resolveCss } from './locator.mjs';
import { evalWithArg } from './eval.mjs';
import { withQuery, COUNT_SOURCE } from './query.mjs';

export class AssertionError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'AssertionError';
    this.code = 'ASSERTION_MISMATCH';
    Object.assign(this, details);
  }
}

const POLL_INTERVAL_MS = 150;

/**
 * @param {object} page ego Page
 * @param {object} step { assert: {kind, expected, ...}, target?, timeoutMs? }
 */
export async function runAssertion(page, step, deps = {}) {
  const assertion = step.assert ?? {};
  const kind = assertion.kind;
  const expected = assertion.expected;
  const timeoutMs = step.timeoutMs ?? 5000;
  const deadline = Date.now() + timeoutMs;
  let actual;
  let lastError = null;

  while (Date.now() < deadline) {
    try {
      actual = await readActual(page, step, assertion, deps);
      if (compare(kind, actual, expected, assertion)) return { actual };
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }

  if (lastError) {
    throw new AssertionError(`断言取值失败 [${kind}]：${lastError.message}`, { kind, expected, cause: lastError.message });
  }
  const err = new AssertionError(`断言失败 [${kind}] expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`, {
    kind,
    expected,
    actual,
  });
  // 业务类断言失败：附带最近相关请求/响应摘要，作为可交付证据（只读，不改变断言语义）
  if (kind === 'noBusinessError' || kind === 'businessMessage' || kind === 'businessErrorEvidence') {
    try {
      err.evidence = { network: await readBusinessEvidence(page, { maxEntries: 3 }, deps) };
    } catch {}
  }
  throw err;
}

async function readActual(page, step, assertion, deps = {}) {
  const kind = assertion.kind;

  if (kind === 'url') return page.url();
  if (kind === 'title') return page.title();
  if (kind === 'predicate') return evalWithArg(page, assertion.expression, assertion.argument);
  if (kind === 'requestMade' || kind === 'responseStatus' || kind === 'responseBody') {
    return readNetwork(page, assertion, deps);
  }
  if (kind === 'noConsoleErrors' || kind === 'consoleContains') {
    return readConsole(page, assertion, deps);
  }
  if (kind === 'noBusinessError' || kind === 'businessMessage') {
    return readBusinessMessages(page, assertion);
  }
  if (kind === 'visual') {
    // 视觉断言需要 PNG 与基线对比：不在页面内求值，交给执行器处理
    throw new AssertionError('visual 断言需由执行器处理（截图 + 基线比对）', { kind });
  }
  // hidden/attached/detached 需要匹配不可见元素（否则语义定位族必然失败）；
  // visible:false 语义等价于 hidden:true，也必须匹配不可见元素。
  const includeHidden = kind === 'hidden' || kind === 'attached' || kind === 'detached'
    || (kind === 'visible' && assertion.expected === false);
  if (kind === 'rowCount') {
    const css = await resolveCss(page, step.target, { includeHidden: true });
    return withQuery(page, COUNT_SOURCE, css);
  }
  if (kind === 'row') {
    return readRowCell(page, step.target, assertion);
  }
  if (kind === 'tableCell' || kind === 'rowByKey') {
    const css = await resolveCss(page, step.target, { includeHidden: true });
    return readTableRow(page, css, assertion);
  }
  if (kind === 'tabActive') {
    return readActiveTab(page);
  }
  if (kind === 'businessErrorEvidence') {
    return readBusinessEvidence(page, assertion, deps);
  }

  const css = await resolveCss(page, step.target, { includeHidden });

  if (kind === 'visible' || kind === 'hidden') {
    const visible = await withQuery(
      page,
      '(find, raw) => { const el = find(raw); if (!el) return false; const r = el.getBoundingClientRect(); const s = el.ownerDocument.defaultView.getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; }',
      css,
    );
    return kind === 'visible' ? visible : !visible;
  }
  if (kind === 'attached' || kind === 'detached') {
    const exists = await withQuery(page, '(find, raw) => !!find(raw)', css);
    return kind === 'attached' ? exists : !exists;
  }
  if (kind === 'enabled' || kind === 'disabled') {
    const enabled = await withQuery(
      page,
      '(find, raw) => { const el = find(raw); if (!el) return false; return !el.disabled && el.getAttribute("aria-disabled") !== "true" && !el.classList.contains("is-disabled"); }',
      css,
    );
    return kind === 'enabled' ? enabled : !enabled;
  }
  if (kind === 'checked') {
    return withQuery(
      page,
      '(find, raw) => { const el = find(raw); if (!el) return false; if (el.type === "checkbox" || el.type === "radio") return el.checked; return el.getAttribute("aria-checked") === "true" || el.classList.contains("is-checked"); }',
      css,
    );
  }
  if (kind === 'editable') {
    return withQuery(
      page,
      '(find, raw) => { const el = find(raw); if (!el) return false; if (el.readOnly || el.disabled) return false; return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName); }',
      css,
    );
  }
  if (kind === 'focused') {
    return withQuery(page, '(find, raw) => { const el = find(raw); return !!el && el.ownerDocument.activeElement === el; }', css);
  }
  if (kind === 'inViewport') {
    return withQuery(
      page,
      '(find, raw) => { const el = find(raw); if (!el) return false; const r = el.getBoundingClientRect(); const w = el.ownerDocument.defaultView; return r.top >= 0 && r.left >= 0 && r.bottom <= w.innerHeight && r.right <= w.innerWidth; }',
      css,
    );
  }
  if (kind === 'value') {
    return withQuery(page, '(find, raw) => { const el = find(raw); return el ? el.value : null; }', css);
  }
  if (kind === 'attribute') {
    return withQuery(page, '(find, a) => { const el = find(a.raw); return el ? el.getAttribute(a.name) : null; }', { raw: css, name: assertion.name });
  }
  if (kind === 'css') {
    return withQuery(
      page,
      '(find, a) => { const el = find(a.raw); if (!el) return null; const w = el.ownerDocument.defaultView; return w.getComputedStyle(el).getPropertyValue(a.property); }',
      { raw: css, property: assertion.property },
    );
  }
  if (kind === 'class') {
    return withQuery(page, '(find, raw) => { const el = find(raw); return el ? el.className : null; }', css);
  }
  if (kind === 'count') {
    return withQuery(page, COUNT_SOURCE, css);
  }
  // text / exactText
  return withQuery(
    page,
    '(find, raw) => { const el = find(raw); if (!el) return null; return (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim(); }',
    css,
  );
}

async function readRowCell(page, target, assertion) {
  const css = await resolveCss(page, target);
  return withQuery(
    page,
    '(find, a) => { const el = find(a.raw); const row = el && el.closest("tr"); if (!row) return null; const cells = Array.from(row.cells).map((td) => (td.innerText || td.textContent || "").replace(/\\s+/g, " ").trim()); if (typeof a.column === "number") return cells[a.column] !== undefined ? cells[a.column] : null; const idx = cells.indexOf(a.column); return idx >= 0 ? cells[idx] : null; }',
    { raw: css, column: assertion.column },
  );
}

/**
 * 表格 DSL：按表头名定位列、按多列键定位行，返回目标单元格文本（tableCell）
 * 或整行文本（rowByKey）。兼容 vxe 固定列（同一 rowid 多个 tr 副本）：按 rowid 去重。
 */
async function readTableRow(page, css, assertion) {
  const source = `(find, a) => {
      const norm = (s) => String(s ?? "").replace(/\\s+/g, " ").trim();
      const el = find(a.raw);
      const scope = el ? (el.closest("table") ?? el) : document;
      const tables = el && el.tagName === "TABLE" ? [el] : [...scope.querySelectorAll("table")];
      const list = tables.length > 0 ? tables : (scope.tagName === "TABLE" ? [scope] : []);
      if (list.length === 0) return { __error: "TABLE_NOT_FOUND" };
      const headersOf = (t) => {
        let cells = [...t.querySelectorAll("thead th")];
        if (cells.length === 0) {
          const first = [...t.querySelectorAll("tr")].find((tr) => tr.querySelector("th"));
          if (first) cells = [...first.querySelectorAll("th")];
        }
        return { cells, names: cells.map((th) => norm(th.textContent)) };
      };
      const colIndexFor = (t, name) => {
        if (typeof name === "number") return name;
        const wanted = norm(name);
        const names = headersOf(t).names;
        const exact = names.findIndex((h) => h === wanted);
        if (exact >= 0) return exact;
        return names.findIndex((h) => h.includes(wanted));
      };
      // vxe 固定列会拆成多个 table：按目标列/行键选择包含必要表头的表
      let table = list[0];
      if (typeof a.column !== "number" || a.rowKey) {
        const needs = [];
        if (typeof a.column !== "number") needs.push(a.column);
        if (a.rowKey) needs.push(...Object.keys(a.rowKey));
        const found = list.find((t) => needs.every((n) => colIndexFor(t, n) >= 0));
        if (found) table = found;
      }
      if (typeof a.column !== "number") {
        const idx = colIndexFor(table, a.column);
        if (idx < 0) return { __error: "COLUMN_NOT_FOUND: " + a.column };
      }
      if (a.rowKey) {
        const missing = Object.keys(a.rowKey).find((k) => colIndexFor(table, k) < 0);
        if (missing !== undefined) return { __error: "COLUMN_NOT_FOUND: " + missing };
      }
      const bodyRows = [...table.querySelectorAll("tbody tr")];
      const rows = (bodyRows.length > 0 ? bodyRows : [...table.querySelectorAll("tr")].filter((tr) => !tr.closest("thead") && !tr.querySelector("th")))
        .filter((tr) => tr.cells && tr.cells.length > 0);
      const seen = new Set();
      const unique = [];
      for (const tr of rows) {
        const id = tr.getAttribute("rowid");
        if (id) { if (seen.has(id)) continue; seen.add(id); }
        unique.push(tr);
      }
      const key = a.rowKey ?? null;
      const exact = a.exact !== false;
      const matches = (tr) => {
        if (!key) return true;
        const cells = [...tr.cells].map((td) => norm(td.textContent));
        return Object.entries(key).every(([k, v]) => {
          const idx = colIndexFor(table, k);
          if (idx < 0 || cells[idx] === undefined) return false;
          const want = norm(v);
          return exact ? cells[idx] === want : cells[idx].includes(want);
        });
      };
      const hit = unique.find(matches);
      if (!hit) return { __error: "ROW_NOT_FOUND" };
      if (a.kind === "rowByKey") return norm(hit.textContent);
      const idx = colIndexFor(table, a.column);
      if (idx < 0) return { __error: "COLUMN_NOT_FOUND: " + a.column };
      const cell = hit.cells[idx];
      return cell ? norm(cell.textContent) : null;
    }`;
  const result = await withQuery(page, source, { raw: css, kind: assertion.kind, column: assertion.column, rowKey: assertion.rowKey ?? null, exact: assertion.exact });
  if (result && typeof result === 'object' && result.__error) {
    throw new AssertionError(`表格断言失败：${result.__error}`, { kind: assertion.kind, tableError: result.__error });
  }
  return result;
}

/**
 * 当前活动标签标题：
 * 1) 页面内活动 tab（role=tab[aria-selected=true] / .is-active）文本；
 * 2) 若无页面内 tab，回退到当前浏览器标签标题 page.title()。
 */
async function readActiveTab(page) {
  const text = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const active = tabs.find((t) => t.getAttribute('aria-selected') === 'true')
      ?? tabs.find((t) => /is-active/.test(t.className || ''));
    return active ? (active.innerText || active.textContent || '').replace(/\s+/g, ' ').trim() : null;
  });
  if (text) return text;
  return (await page.title()) ?? '';
}

/**
 * 业务证据断言：返回最近相关请求/响应的摘要文本，供 contains 断言；
 * 失败时执行器会把该摘要作为 evidence 附带。
 */
async function readBusinessEvidence(page, assertion, deps = {}) {
  if (deps?.pump) await deps.pump.flush();
  const events = deps?.pump ? deps.pump.snapshot('network') : await page.events();
  const pattern = assertion.pattern ? new RegExp(assertion.pattern) : null;
  const maxEntries = assertion.maxEntries ?? 5;
  const responses = events
    .filter((e) => e.method === 'Network.responseReceived')
    .filter((e) => !pattern || pattern.test(e.params?.response?.url ?? ''))
    .slice(-maxEntries);
  const parts = [];
  for (const hit of responses) {
    const url = hit.params?.response?.url ?? '';
    const status = hit.params?.response?.status ?? '';
    let body = '';
    try {
      const r = await page.cdp('Network.getResponseBody', { requestId: hit.params.requestId });
      body = String(r?.body ?? '').slice(0, 2000);
    } catch {}
    parts.push(`${status} ${url} ${body}`.trim());
  }
  return parts.join('\n');
}

async function readNetwork(page, assertion, deps = {}) {
  // 优先用事件泵（非消耗）；无泵时回退到 page.events()
  if (deps?.pump) await deps.pump.flush();
  const events = deps?.pump ? deps.pump.snapshot('network') : await page.events();
  const pattern = assertion.pattern ? new RegExp(assertion.pattern) : null;
  const match = (url) => (pattern ? pattern.test(url) : true);

  if (assertion.kind === 'requestMade') {
    const hit = events.find(
      (e) => e.method === 'Network.requestWillBeSent' && match(e.params?.request?.url ?? ''),
    );
    return Boolean(hit);
  }
  if (assertion.kind === 'responseStatus') {
    const hit = events.find(
      (e) => e.method === 'Network.responseReceived' && match(e.params?.response?.url ?? ''),
    );
    return hit ? hit.params.response.status : null;
  }
  // responseBody：先找响应，再取 body
  const hit = events.find(
    (e) => e.method === 'Network.responseReceived' && match(e.params?.response?.url ?? ''),
  );
  if (!hit) return null;
  try {
    const body = await page.cdp('Network.getResponseBody', { requestId: hit.params.requestId });
    return body?.body ?? null;
  } catch {
    return null;
  }
}

async function readConsole(page, assertion, deps = {}) {
  if (deps?.pump) await deps.pump.flush();
  const events = deps?.pump ? deps.pump.snapshot('console') : await page.events();
  const messages = events
    .filter((e) => e.method === 'Runtime.consoleAPICalled')
    .map((e) => ({
      type: e.params?.type,
      text: (e.params?.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '),
      // 毫秒时间戳：优先泵内接收时间；无泵时按「刚收到」处理
      ts: Number(e._receivedAt ?? (e.params?.timestamp ? e.params.timestamp * 1000 : Date.now())),
    }));
  const hasWindow = assertion.withinMs !== undefined || Boolean(assertion.since);
  const timed = hasWindow
    ? messages.filter((m) => inTimeWindow(m.ts, assertion))
    // 无显式时间窗：只统计当前页面代际之后的 console（避免上一页错误跨导航污染）
    : messages.filter((m) => !deps?.pageEpoch || !m.ts || m.ts >= deps.pageEpoch);
  if (assertion.kind === 'noConsoleErrors') {
    const errors = timed.filter((m) => m.type === 'error');
    return errors.length === 0;
  }
  const expected = String(assertion.expected ?? '');
  const hit = timed.find((m) => m.text.includes(expected));
  return hit ? hit.text : '';
}

/** 时间窗判定（毫秒）：since（ISO）与 withinMs（相对当前） */
export function inTimeWindow(ts, assertion, now = Date.now()) {
  let min = null;
  if (assertion.withinMs !== undefined) min = now - Number(assertion.withinMs);
  else if (assertion.since) {
    const parsed = Date.parse(assertion.since);
    if (Number.isFinite(parsed)) min = parsed;
  }
  if (min === null) return true;
  return !ts || ts >= min;
}

async function readBusinessMessages(page, assertion) {
  const messages = await page.evaluate((customSelectors) => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const selectors = [
      '.el-message', '.elPlus-message', '.el-notification', '.elPlus-notification',
      '.ant-message', '.ant-notification', '.vxe-message',
      '[class*="message"]', '[class*="toast"]', '[class*="notify"]', '[role="alert"]',
      ...(customSelectors ?? []),
    ];
    return [...new Set(selectors.flatMap((s) => [...document.querySelectorAll(s)]))]
      .filter(visible)
      .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  }, assertion.selectors ?? []);

  if (assertion.kind === 'noBusinessError') {
    // 业务错误通常包含这些词；可用 assertion.pattern 覆盖
    const errorPattern = assertion.pattern ? new RegExp(assertion.pattern) : /不允许|失败|错误|异常|不能|禁止|已存在|无权限|请填写|请选择/;
    const hit = messages.find((m) => errorPattern.test(m));
    return hit === undefined ? true : false;
  }
  const expected = String(assertion.expected ?? '');
  const hit = messages.find((m) => m.includes(expected));
  return hit ?? '';
}

function compare(kind, actual, expected, assertion) {
  const equals = () => {
    if (typeof expected === 'boolean') return Boolean(actual) === expected;
    if (typeof expected === 'number') return Number(actual) === expected;
    return String(actual ?? '') === String(expected ?? '');
  };
  switch (kind) {
    case 'visible':
    case 'hidden':
    case 'attached':
    case 'detached':
    case 'enabled':
    case 'disabled':
    case 'checked':
    case 'editable':
    case 'focused':
    case 'inViewport':
    case 'noConsoleErrors':
    case 'noBusinessError':
    case 'requestMade':
      return Boolean(actual) === (expected === true || expected === 'true');
    case 'count':
    case 'rowCount':
    case 'responseStatus':
      return Number(actual) === Number(expected);
    case 'text':
    case 'class':
    case 'businessMessage':
    case 'consoleContains':
    case 'responseBody':
    case 'tableCell':
    case 'rowByKey':
    case 'tabActive':
    case 'businessErrorEvidence':
      return String(actual ?? '').includes(String(expected ?? ''));
    case 'url':
    case 'title':
      return String(actual ?? '').includes(String(expected ?? ''));
    default:
      return equals();
  }
}
