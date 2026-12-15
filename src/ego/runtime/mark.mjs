/**
 * 通用「页面内匹配 → 打标记 → 返回 CSS」。
 *
 * 覆盖 ego 原生 `loc=` 之外的定位族，并统一处理：
 * - 跨文档：主文档 + 同源 iframe（含嵌套），断言可查到 iframe 内的标记；
 * - includeHidden：hidden/attached/detached 断言需要匹配不可见元素；
 * - role/href/xpath 也能转成 CSS（动作与断言共用同一套语义）。
 */

export const MARK_ATTR = 'data-nltest';

const ROLE_SELECTORS = {
  button: 'button,[role="button"],input[type="button"],input[type="submit"]',
  link: 'a[href],[role="link"]',
  textbox: 'input:not([type]),input[type="text"],input[type="password"],textarea,[role="textbox"]',
  checkbox: 'input[type="checkbox"],[role="checkbox"]',
  radio: 'input[type="radio"],[role="radio"]',
  combobox: 'select,[role="combobox"]',
  heading: 'h1,h2,h3,h4,h5,h6,[role="heading"]',
  img: 'img,[role="img"]',
  table: 'table,[role="table"]',
  row: 'tr,[role="row"]',
  cell: 'td,[role="cell"],[role="gridcell"]',
  dialog: 'dialog,[role="dialog"]',
  menuitem: '[role="menuitem"]',
  tab: '[role="tab"]',
  listitem: 'li,[role="listitem"]',
  paragraph: 'p,[role="paragraph"]',
};

/**
 * @param {object} page ego Page
 * @param {string} kind testid|placeholder|label|text|alt|title|href|role|xpath
 * @param {object} candidate
 * @param {{includeHidden?:boolean}} [options]
 * @returns {Promise<string>} CSS 选择器（[data-nltest="..."]）
 */
export async function markBy(page, kind, candidate, options = {}) {
  const token = `m${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const outcome = await page.evaluate(
    (p) => {
      const normalize = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      const includeHidden = Boolean(p.includeHidden);
      const visible = (el) => {
        if (!el || !el.isConnected) return false;
        if (includeHidden) return true;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const docs = [];
      const walk = (doc, depth) => {
        if (!doc || depth > 4 || docs.includes(doc)) return;
        docs.push(doc);
        for (const f of doc.querySelectorAll('iframe, frame')) {
          try { if (f.contentDocument) walk(f.contentDocument, depth + 1); } catch (e) {}
        }
      };
      walk(document, 0);
      // 同时遍历 open shadow root（微前端/组件库常见），不改变主文档优先级
      const shadowRoots = [];
      const walkShadow = (root, depth) => {
        if (!root || depth > 4) return;
        let els;
        try { els = [...root.querySelectorAll('*')]; } catch (e) { return; }
        for (const el of els) {
          if (el.shadowRoot) {
            shadowRoots.push(el.shadowRoot);
            walkShadow(el.shadowRoot, depth + 1);
          }
        }
      };
      for (const doc of docs) walkShadow(doc, 0);
      const roots = [...docs, ...shadowRoots];
      const findAll = (selector) => roots.flatMap((root) => {
        try { return [...root.querySelectorAll(selector)]; } catch (e) { return []; }
      });

      const c = p.candidate;
      const attr = p.attr;
      const token = p.token;
      const exact = c.exact !== false;
      const matches = (text, wanted) => {
        const a = normalize(text);
        const b = normalize(wanted);
        return exact ? a === b : a.includes(b);
      };
      // 文本归一：忽略大小写（与 ego 原生 text= 语义一致）
      const ciMatches = (text, wanted) => {
        const a = normalize(text).toLowerCase();
        const b = normalize(wanted).toLowerCase();
        return exact ? a === b : a.includes(b);
      };
      const value = c.text ?? c.value ?? c.testId;
      let hits = [];

      switch (p.kind) {
        case 'testid':
          hits = findAll(`[data-testid="${CSS.escape(String(value))}"]`);
          break;
        case 'placeholder':
          hits = findAll('[placeholder]').filter((el) => matches(el.getAttribute('placeholder'), value));
          break;
        case 'alt':
          hits = findAll('[alt]').filter((el) => matches(el.getAttribute('alt'), value));
          break;
        case 'title':
          hits = findAll('[title]').filter((el) => matches(el.getAttribute('title'), value));
          break;
        case 'css':
          hits = findAll(String(c.selector ?? ''));
          break;
        case 'label': {
          hits = findAll('[aria-label]').filter((el) => matches(el.getAttribute('aria-label'), value));
          if (hits.length === 0) {
            const labels = roots.flatMap((root) => [...root.querySelectorAll('label')])
              .filter((el) => matches(el.textContent, value));
            for (const label of labels) {
              const forId = label.getAttribute('for');
              const root = label.getRootNode?.() ?? label.ownerDocument;
              if (forId && typeof root.getElementById === 'function') {
                const ctl = root.getElementById(forId);
                if (ctl) hits.push(ctl);
              }
              const inner = label.querySelector('input,textarea,select');
              if (inner) hits.push(inner);
            }
          }
          break;
        }
        case 'text': {
          const leaves = roots.flatMap((root) => [...root.querySelectorAll('*')]).filter(
            (el) => el.children.length === 0 && ciMatches(el.textContent, value),
          );
          hits = leaves.map((el) => el.closest('button,a,[role="button"],label,li,td,th') ?? el);
          break;
        }
        case 'href': {
          const raw = String(value);
          hits = findAll('a[href]').filter((el) => {
            const hrefRaw = el.getAttribute('href') ?? '';
            const abs = el.href ?? '';
            return hrefRaw === raw || abs === raw || abs.endsWith(raw) || hrefRaw.includes(raw);
          });
          break;
        }
        case 'role': {
          const selector = c.__roleSelector ?? `[role="${CSS.escape(String(c.role))}"]`;
          hits = findAll(selector);
          if (c.name !== undefined) {
            const wanted = normalize(c.name);
            const contains = c.nameContains === true || c.exact === false;
            hits = hits.filter((el) => {
              const label = el.getAttribute('aria-label') ?? el.innerText ?? el.value ?? el.textContent ?? '';
              const t = normalize(label);
              return contains ? t.includes(wanted) : t === wanted;
            });
          }
          if (c.hasText !== undefined) {
            // hasText 始终按子串过滤（exact 只作用于 name）
            const wanted = normalize(c.hasText).toLowerCase();
            hits = hits.filter((el) => normalize(el.textContent).toLowerCase().includes(wanted));
          }
          break;
        }
        case 'xpath': {
          for (const doc of docs) {
            try {
              const r = doc.evaluate(String(c.selector), doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
              for (let i = 0; i < r.snapshotLength; i += 1) hits.push(r.snapshotItem(i));
            } catch (e) {}
          }
          break;
        }
        default:
          return { ok: false, code: 'LOCATOR_UNSUPPORTED' };
      }

      hits = [...new Set(hits)].filter(visible);
      if (hits.length === 0) return { ok: false, code: 'LOCATOR_NOT_FOUND' };
      // nth：显式选择第 N 个（-1 = 最后一个），用于消解同名多命中（如「资信开户申请」vs「(批量)」）
      if (typeof c.nth === 'number') {
        const idx = c.nth < 0 ? hits.length + c.nth : c.nth;
        if (idx < 0 || idx >= hits.length) return { ok: false, code: 'LOCATOR_NTH_OUT_OF_RANGE', count: hits.length };
        hits = [hits[idx]];
      }
      if (hits.length > 1) return { ok: false, code: 'LOCATOR_AMBIGUOUS', count: hits.length };
      hits[0].setAttribute(attr, token);
      return { ok: true };
    },
    {
      kind,
      candidate: { ...candidate, __roleSelector: ROLE_SELECTORS[candidate.role] },
      token,
      attr: MARK_ATTR,
      includeHidden: Boolean(options.includeHidden),
    },
  );

  if (!outcome?.ok) {
    const code = outcome?.code ?? 'LOCATOR_NOT_FOUND';
    const err = new Error(`${kind} 定位失败：${code}${outcome?.count ? `（命中 ${outcome.count} 个）` : ''}`);
    err.code = code;
    err.details = outcome ?? {};
    throw err;
  }
  return `[${MARK_ATTR}="${token}"]`;
}
