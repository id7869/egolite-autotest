/**
 * 通用定位解析（运行时侧，ego 内执行）。
 *
 * 设计目标：**与前端无关**。
 * - 原生支持的族（role/css/href/xpath）直接返回选择器；
 * - 其余族（testid/label/placeholder/text/alt/title）在页面内匹配 → 打 data-nltest 标记 → 返回 CSS；
 * - 表格行（row）按「key 列匹配行 → 行内目标」处理，兼容固定列 DOM 副本；
 * - 多候选按顺序尝试，命中即用；全部失败才报错。
 */

export const MARK_ATTR = 'data-nltest';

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
export async function resolveTarget(page, target) {
  const candidates = normalizeCandidates(target);
  if (candidates.length === 0) throw new LocatorError('LOCATOR_EMPTY', '定位器为空');
  const failures = [];
  for (const candidate of candidates) {
    try {
      const resolved = await resolveCandidate(page, candidate);
      if (resolved) return resolved;
    } catch (error) {
      failures.push({ candidate, message: String(error && error.message) });
    }
  }
  throw new LocatorError('LOCATOR_NOT_FOUND', `全部候选均未命中：${JSON.stringify(candidates)}`, { failures });
}

/** 解析为纯 CSS（断言/取值用） */
export async function resolveCss(page, target) {
  const resolved = await resolveTarget(page, target);
  if (resolved.css) return resolved.css;
  if (resolved.selector.startsWith('loc=css:')) return resolved.selector.slice('loc=css:'.length);
  if (resolved.selector.startsWith('loc=href:')) {
    return `[href="${cssEscapeString(resolved.selector.slice('loc=href:'.length))}"]`;
  }
  // role/xpath 无法直接转 CSS：用标记兜底
  return markBySelector(page, resolved.selector);
}

/**
 * 在指定作用域内求值（断言用）。
 * 普通元素：作用域是 document；frame 子元素：作用域是该 iframe 的 contentDocument。
 * 返回 { scope: 'document'|'frame', css }。
 */
export async function resolveScope(page, target) {
  const resolved = await resolveTarget(page, target);
  return { scope: resolved.kind === 'frame' ? 'frame' : 'document', css: resolved.css };
}

function normalizeCandidates(target) {
  if (!target) return [];
  if (Array.isArray(target.candidates)) return target.candidates;
  return [target];
}

function cssEscapeString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function resolveCandidate(page, candidate) {
  const by = candidate.by;
  switch (by) {
    case 'css':
      return { selector: `loc=css:${candidate.selector}`, css: candidate.selector, kind: 'css' };
    case 'href':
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
      return resolveByMark(page, candidate);
    case 'row':
      return resolveRow(page, candidate);
    case 'frame':
      return resolveInFrame(page, candidate);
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
  if (candidate.name === undefined) {
    return { selector: `loc=role:${candidate.role}`, kind: 'role' };
  }
  const op = candidate.exact === false ? '*=' : '=';
  const selector = `loc=role:${candidate.role}[name${op}"${cssEscapeString(candidate.name)}"]`;
  return { selector, kind: 'role' };
}

/** 通用：页面内匹配 → 打标记 → 返回 CSS */
async function resolveByMark(page, candidate) {
  const token = `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const outcome = await page.evaluate(
    (p) => {
      const attr = p.attr;
      const token = p.token;
      const c = p.candidate;
      const normalize = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      const exact = c.exact !== false;
      const matches = (text, wanted) => {
        const a = normalize(text);
        const b = normalize(wanted);
        return exact ? a === b : a.includes(b);
      };
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const value = c.text ?? c.value ?? c.testId;

      let hits = [];
      if (p.kind === 'testid') {
        hits = [...document.querySelectorAll(`[data-testid="${CSS.escape(String(value))}"]`)];
      } else if (p.kind === 'placeholder') {
        hits = [...document.querySelectorAll('[placeholder]')].filter((el) =>
          matches(el.getAttribute('placeholder'), value),
        );
      } else if (p.kind === 'alt') {
        hits = [...document.querySelectorAll('[alt]')].filter((el) => matches(el.getAttribute('alt'), value));
      } else if (p.kind === 'title') {
        hits = [...document.querySelectorAll('[title]')].filter((el) => matches(el.getAttribute('title'), value));
      } else if (p.kind === 'label') {
        hits = [...document.querySelectorAll('[aria-label]')].filter((el) =>
          matches(el.getAttribute('aria-label'), value),
        );
        if (hits.length === 0) {
          for (const label of [...document.querySelectorAll('label')].filter((el) =>
            matches(el.textContent, value),
          )) {
            const forId = label.getAttribute('for');
            if (forId) {
              const ctl = document.getElementById(forId);
              if (ctl) hits.push(ctl);
            }
            const inner = label.querySelector('input,textarea,select');
            if (inner) hits.push(inner);
          }
        }
      } else {
        // text：叶子节点匹配 → 取可交互祖先
        const leaves = [...document.querySelectorAll('body *')].filter(
          (el) => el.children.length === 0 && matches(el.textContent, value),
        );
        hits = leaves.map((el) => el.closest('button,a,[role="button"],label,li,td,th') ?? el);
      }

      hits = [...new Set(hits)].filter(isVisible);
      if (hits.length === 0) return { ok: false, code: 'LOCATOR_NOT_FOUND' };
      if (hits.length > 1) return { ok: false, code: 'LOCATOR_AMBIGUOUS', count: hits.length };
      hits[0].setAttribute(attr, token);
      return { ok: true };
    },
    { kind: candidate.by, candidate, token, attr: MARK_ATTR },
  );

  if (!outcome.ok) {
    throw new LocatorError(outcome.code, `${candidate.by} 定位失败：${outcome.code}`, outcome);
  }
  const css = `[${MARK_ATTR}="${token}"]`;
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
      const rows = [...document.querySelectorAll(tableSel)].flatMap((t) => [...t.querySelectorAll('tr')]);
      const key = normalize(c.key);
      const keyColumn = c.keyColumn;

      const rowHits = rows.filter((tr) => {
        const cells = [...tr.cells];
        if (keyColumn !== undefined) {
          const idx =
            typeof keyColumn === 'number'
              ? keyColumn
              : cells.findIndex((td) => normalize(td.textContent) === keyColumn);
          return idx >= 0 && normalize(cells[idx]?.textContent) === key;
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

/** 把任意选择器标记成 CSS（断言兜底用） */
async function markBySelector(page, selector) {
  const token = `m${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const outcome = await page.evaluate(
    (p) => {
      const attr = p.attr;
      const sel = p.selector;
      let el = null;
      try {
        el = document.querySelector(sel);
      } catch {
        return { ok: false, code: 'SELECTOR_INVALID' };
      }
      if (!el) return { ok: false, code: 'LOCATOR_NOT_FOUND' };
      el.setAttribute(attr, p.token);
      return { ok: true };
    },
    { selector, token, attr: MARK_ATTR },
  );
  if (!outcome.ok) throw new LocatorError(outcome.code, `选择器无法转 CSS：${selector}`);
  return `[${MARK_ATTR}="${token}"]`;
}
