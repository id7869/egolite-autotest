/**
 * 通用定位解析（运行时侧，ego 内执行）。
 *
 * 设计目标：**与前端无关**。
 * - 原生支持的族（role/css/href/xpath）直接返回选择器；
 * - 其余族（testid/label/placeholder/text/alt/title）在页面内匹配 → 打 data-nltest 标记 → 返回 CSS；
 * - 表格行（row）按「key 列匹配行 → 行内目标」处理，兼容固定列 DOM 副本；
 * - 多候选按顺序尝试，命中即用；全部失败才报错。
 */

import { markBy, MARK_ATTR } from './mark.mjs';

export { MARK_ATTR };

export class LocatorError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'LocatorError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * 解析目标为 ego 可用的选择器。
 * @returns {Promise<{selector: string, css?: string, kind: string}>}
 */
export async function resolveTarget(page, target, options = {}) {
  const candidates = normalizeCandidates(target).map(expandFrameCandidate);
  if (candidates.length === 0) throw new LocatorError('LOCATOR_EMPTY', '定位器为空');
  const failures = [];
  let ambiguous = null;
  for (const candidate of candidates) {
    try {
      const resolved = await resolveCandidate(page, candidate, options);
      if (resolved) return resolved;
    } catch (error) {
      failures.push({ candidate, message: String(error && error.message) });
      if (error && error.code === 'LOCATOR_AMBIGUOUS') ambiguous = error;
    }
  }
  // 多命中是「收紧定位」信号，不能降级成 NOT_FOUND（否则 Agent 会改错方向）
  if (ambiguous) {
    throw new LocatorError('LOCATOR_AMBIGUOUS', ambiguous.message, { failures, ...(ambiguous.details ?? {}) });
  }
  throw new LocatorError('LOCATOR_NOT_FOUND', `全部候选均未命中：${JSON.stringify(candidates)}`, { failures });
}

/** 目标可带 frame 字段限定 iframe 作用域：{ frame: {name|url|index|selector}, by: ... } */
function expandFrameCandidate(candidate) {
  if (candidate && candidate.frame && candidate.by !== 'frame') {
    const { frame, ...inner } = candidate;
    return { by: 'frame', ...(typeof frame === 'object' ? frame : {}), then: inner };
  }
  return candidate;
}

/** 解析为纯 CSS（断言/取值用）；role/xpath/href 等统一打标记 */
export async function resolveCss(page, target, options = {}) {
  const resolved = await resolveTarget(page, target, options);
  if (resolved.kind === 'ref' || String(resolved.selector ?? '').startsWith('@') || String(resolved.selector ?? '').startsWith('ref=')) {
    throw new LocatorError('LOCATOR_UNSUPPORTED', 'ref 定位仅支持动作，断言请使用语义定位（role/label/text/css/testid）');
  }
  if (resolved.css) return resolved.css;
  if (resolved.selector.startsWith('loc=css:')) return resolved.selector.slice('loc=css:'.length);
  if (resolved.selector.startsWith('loc=href:')) {
    return markBy(page, 'href', { value: resolved.selector.slice('loc=href:'.length) }, options);
  }
  if (resolved.selector.startsWith('loc=role:')) {
    const spec = resolved.selector.slice('loc=role:'.length);
    const m = spec.match(/^([^\[]+)(?:\[name(\*?)=?"(.*)"\])?$/);
    return markBy(page, 'role', {
      role: (m?.[1] ?? '').trim(),
      ...(m?.[3] !== undefined ? { name: m[3], exact: m[2] !== '*' } : {}),
    }, options);
  }
  if (resolved.selector.startsWith('xpath=')) {
    return markBy(page, 'xpath', { selector: resolved.selector.slice('xpath='.length) }, options);
  }
  throw new LocatorError('LOCATOR_UNSUPPORTED', `无法转换为 CSS：${resolved.selector}`);
}

function normalizeCandidates(target) {
  if (!target) return [];
  if (Array.isArray(target.candidates)) return target.candidates;
  return [target];
}

function cssEscapeString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function resolveCandidate(page, candidate, options = {}) {
  const by = candidate.by;
  // ref：ego snapshot ref（"@21" / "ref=21"）直接交给原生动作，不做页面内匹配
  if (candidate.ref !== undefined && (by === undefined || by === 'ref')) {
    const raw = String(candidate.ref).trim();
    const value = raw.startsWith('@') || raw.startsWith('ref=') ? raw : `@${raw}`;
    return { selector: value, kind: 'ref' };
  }
  switch (by) {
    case 'ref': {
      const raw = String(candidate.ref ?? candidate.value ?? '').trim();
      const value = raw.startsWith('@') || raw.startsWith('ref=') ? raw : `@${raw}`;
      return { selector: value, kind: 'ref' };
    }
    case 'css':
      if (typeof candidate.nth === 'number') {
        return resolveByMark(page, { ...candidate, by: 'css' }, options);
      }
      return { selector: `loc=css:${candidate.selector}`, css: candidate.selector, kind: 'css' };
    case 'href':
      if (typeof candidate.nth === 'number') {
        return resolveByMark(page, { ...candidate, by: 'href' }, options);
      }
      return { selector: `loc=href:${candidate.href ?? candidate.value}`, kind: 'href' };
    case 'xpath':
      return { selector: `xpath=${candidate.selector}`, kind: 'xpath' };
    case 'role':
      return resolveRole(page, candidate);
    case 'testid':
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title':
      return resolveByMark(page, candidate, options);
    case 'row':
      return resolveRow(page, candidate, options);
    case 'frame':
      return resolveInFrame(page, candidate, options);
    default:
      throw new LocatorError('LOCATOR_UNSUPPORTED', `不支持的定位族：${by}`);
  }
}

/**
 * iframe 定位：把定位限定在指定 iframe 内。
 *
 * ego 的 `loc=css` / `loc=role` 会自动穿透同源 iframe，因此「穿透」不需要额外处理；
 * 这里解决的是**限定作用域**：当多个 iframe 里有相同元素时，先定位 iframe，
 * 再在 iframe 的 contentDocument 内匹配并打标记。
 *
 * candidate:
 *   { by:'frame', target?:TargetIR, name?, url?, index?, selector?, then?:TargetIR }
 */
async function resolveInFrame(page, candidate) {
  const token = `f${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const outcome = await page.evaluate(
    (p) => {
      const attr = p.attr;
      const token = p.token;
      const c = p.candidate;
      const frames = [...document.querySelectorAll('iframe, frame')];

      // 1) 选 iframe
      let frameEls = frames;
      if (c.index !== undefined) {
        frameEls = frames[c.index] ? [frames[c.index]] : [];
      } else if (c.selector) {
        frameEls = [...document.querySelectorAll(c.selector)];
      } else if (c.name !== undefined) {
        frameEls = frames.filter((f) => f.getAttribute('name') === c.name || f.id === c.name);
      } else if (c.url !== undefined) {
        frameEls = frames.filter((f) => String(f.getAttribute('src') ?? '').includes(c.url));
      }
      if (frameEls.length === 0) return { ok: false, code: 'FRAME_NOT_FOUND' };
      if (frameEls.length > 1) return { ok: false, code: 'FRAME_AMBIGUOUS', count: frameEls.length };

      let doc;
      try {
        doc = frameEls[0].contentDocument;
      } catch {
        return { ok: false, code: 'FRAME_CROSS_ORIGIN' };
      }
      if (!doc) return { ok: false, code: 'FRAME_NOT_READY' };

      // 2) 在 iframe 内匹配
      const then = c.then;
      if (!then) {
        // 没有子定位：标记 iframe 本身
        frameEls[0].setAttribute(attr, token);
        return { ok: true, scope: 'frame' };
      }

      const normalize = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      const exact = then.exact !== false;
      const matches = (text, wanted) => {
        const a = normalize(text);
        const b = normalize(wanted);
        return exact ? a === b : a.includes(b);
      };
      const value = then.text ?? then.value ?? then.testId;
      let hits = [];
      if (then.by === 'css') hits = [...doc.querySelectorAll(then.selector)];
      else if (then.by === 'xpath') {
        const r = doc.evaluate(then.selector, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        for (let i = 0; i < r.snapshotLength; i += 1) hits.push(r.snapshotItem(i));
      } else if (then.by === 'testid') hits = [...doc.querySelectorAll(`[data-testid="${CSS.escape(String(value))}"]`)];
      else if (then.by === 'placeholder') hits = [...doc.querySelectorAll('[placeholder]')].filter((el) => matches(el.getAttribute('placeholder'), value));
      else if (then.by === 'label') {
        hits = [...doc.querySelectorAll('[aria-label]')].filter((el) => matches(el.getAttribute('aria-label'), value));
        if (hits.length === 0) {
          for (const label of [...doc.querySelectorAll('label')].filter((el) => matches(el.textContent, value))) {
            const forId = label.getAttribute('for');
            if (forId) { const ctl = doc.getElementById(forId); if (ctl) hits.push(ctl); }
            const inner = label.querySelector('input,textarea,select');
            if (inner) hits.push(inner);
          }
        }
      } else if (then.by === 'role') {
        const map = {
          button: 'button,[role="button"]', link: 'a[href],[role="link"]',
          textbox: 'input:not([type]),input[type="text"],input[type="password"],textarea,[role="textbox"]',
          checkbox: 'input[type="checkbox"]', radio: 'input[type="radio"]',
          combobox: 'select,[role="combobox"]', heading: 'h1,h2,h3,h4,h5,h6',
        };
        hits = [...doc.querySelectorAll(map[then.role] ?? `[role="${CSS.escape(then.role)}"]`)];
        if (then.name !== undefined) {
          hits = hits.filter((el) => matches(el.getAttribute('aria-label') ?? el.textContent ?? el.value, then.name));
        }
      } else {
        const leaves = [...doc.querySelectorAll('body *')].filter((el) => el.children.length === 0 && matches(el.textContent, value));
        hits = leaves.map((el) => el.closest('button,a,[role="button"],label') ?? el);
      }

      hits = [...new Set(hits)];
      if (typeof then.nth === 'number') {
        const idx = then.nth < 0 ? hits.length + then.nth : then.nth;
        if (idx < 0 || idx >= hits.length) return { ok: false, code: 'LOCATOR_NTH_OUT_OF_RANGE', count: hits.length };
        hits = [hits[idx]];
      }
      if (hits.length === 0) return { ok: false, code: 'LOCATOR_NOT_FOUND_IN_FRAME' };
      if (hits.length > 1) return { ok: false, code: 'LOCATOR_AMBIGUOUS_IN_FRAME', count: hits.length };
      hits[0].setAttribute(attr, token);
      return { ok: true, scope: 'frame-child' };
    },
    { candidate, token, attr: MARK_ATTR },
  );

  if (!outcome.ok) throw new LocatorError(outcome.code, `iframe 定位失败：${outcome.code}`, outcome);
  const css = `[${MARK_ATTR}="${token}"]`;
  return { selector: `loc=css:${css}`, css, kind: 'frame', scope: outcome.scope };
}

async function resolveRole(page, candidate) {
  if (!candidate.role) throw new LocatorError('LOCATOR_INVALID', 'role 定位缺少 role');
  // hasText / nth 需要页面内过滤，走 mark 通道（原生 loc=role 不支持文本子串组合）
  if (candidate.hasText !== undefined || typeof candidate.nth === 'number') {
    return resolveByMark(page, { ...candidate, by: 'role' }, {});
  }
  if (candidate.name === undefined) {
    return { selector: `loc=role:${candidate.role}`, kind: 'role' };
  }
  // nameContains:true 或 exact:false → 名称子串匹配
  const contains = candidate.nameContains === true || candidate.exact === false;
  const op = contains ? '*=' : '=';
  const selector = `loc=role:${candidate.role}[name${op}"${cssEscapeString(candidate.name)}"]`;
  return { selector, kind: 'role' };
}

/** 通用：页面内匹配 → 打标记 → 返回 CSS */
/** 通用：页面内匹配 → 打标记 → 返回 CSS（mark.mjs 统一实现） */
async function resolveByMark(page, candidate, options = {}) {
  const css = await markBy(page, candidate.by, candidate, options);
  return { selector: `loc=css:${css}`, css, kind: candidate.by };
}

/**
 * 表格行定位。
 * 支持两种用法：
 * - actionBy:'css' + selector：行内 CSS
 * - actionBy:'text' + actionText：行内文本
 * - 只读模式：actionBy:'self'，返回行本身（用于断言）
 *
 * 固定列副本处理：优先选择「包含可见目标」的行副本。
 */
async function resolveRow(page, candidate) {
  const token = `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const outcome = await page.evaluate(
    (p) => {
      const attr = p.attr;
      const token = p.token;
      const c = p.candidate;
      const normalize = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const tableSel = c.table ?? 'table';
      const tables = [...document.querySelectorAll(tableSel)];
      const rows = tables.flatMap((t) => [...t.querySelectorAll('tr')]);
      const key = normalize(c.key);
      const keyColumn = c.keyColumn;

      const resolveColumnIndex = (tr) => {
        if (keyColumn === undefined) return -1;
        if (typeof keyColumn === 'number') return keyColumn;
        // 字符串：优先按表头文本找列，找不到再按 key 列内容匹配
        const table = tr.closest('table');
        const heads = table ? [...table.querySelectorAll('thead th')].map((th) => normalize(th.textContent)) : [];
        const fromHead = heads.findIndex((h) => h === keyColumn);
        return fromHead;
      };

      const rowHits = rows.filter((tr) => {
        const cells = [...tr.cells];
        if (keyColumn !== undefined) {
          const idx = resolveColumnIndex(tr);
          if (idx >= 0) return normalize(cells[idx]?.textContent) === key;
          return normalize(tr.textContent).includes(key);
        }
        return normalize(tr.textContent).includes(key);
      });
      if (rowHits.length === 0) return { ok: false, code: 'ROW_NOT_FOUND' };

      // 同 rowid 可能有多个副本（固定列）：按 rowid 聚合
      const byRowId = new Map();
      for (const tr of rowHits) {
        const id = tr.getAttribute('rowid') ?? `idx-${rowHits.indexOf(tr)}`;
        if (!byRowId.has(id)) byRowId.set(id, []);
        byRowId.get(id).push(tr);
      }
      const groups = [...byRowId.values()];
      if (groups.length > 1) return { ok: false, code: 'ROW_AMBIGUOUS', count: groups.length };

      const copies = groups[0];
      // 目标元素
      let target = null;
      let targetRow = null;
      if (c.actionBy === 'css') {
        for (const tr of copies) {
          const el = tr.querySelector(c.selector);
          if (el && isVisible(el)) { target = el; targetRow = tr; break; }
        }
      } else if (c.actionBy === 'text') {
        const want = normalize(c.actionText);
        for (const tr of copies) {
          const el = [...tr.querySelectorAll('button,a,[role="button"],span,div,td')].find(
            (x) => normalize(x.textContent) === want && isVisible(x),
          );
          if (el) { target = el; targetRow = tr; break; }
        }
      } else {
        // self：返回整行（选第一份可见的）
        target = copies.find(isVisible) ?? copies[0];
        targetRow = target;
      }

      if (!target) return { ok: false, code: 'ROW_ACTION_NOT_FOUND' };
      target.setAttribute(attr, token);
      return { ok: true, rowText: normalize(targetRow?.textContent).slice(0, 120) };
    },
    { candidate, token, attr: MARK_ATTR },
  );

  if (!outcome.ok) throw new LocatorError(outcome.code, `表格行定位失败：${outcome.code}`, outcome);
  const css = `[${MARK_ATTR}="${token}"]`;
  return { selector: `loc=css:${css}`, css, kind: 'row', rowText: outcome.rowText };
}

