/** 页面内「跨文档查找」辅助：主文档 + 同源 iframe（含嵌套）+ open shadow root */
const FIND_SOURCE = `(function () {
  const roots = [];
  const seen = new Set();
  const add = (root) => { if (!root || seen.has(root)) return; seen.add(root); roots.push(root); };
  const walkDoc = (doc, depth) => {
    if (!doc || depth > 4 || seen.has(doc)) return;
    add(doc);
    for (const f of doc.querySelectorAll('iframe, frame')) {
      try { if (f.contentDocument) walkDoc(f.contentDocument, depth + 1); } catch (e) {}
    }
  };
  const walkShadow = (root, depth) => {
    if (!root || depth > 4) return;
    let els;
    try { els = [...root.querySelectorAll('*')]; } catch (e) { return; }
    for (const el of els) {
      if (el.shadowRoot) {
        add(el.shadowRoot);
        walkShadow(el.shadowRoot, depth + 1);
      }
    }
  };
  walkDoc(document, 0);
  const docRoots = roots.slice();
  for (const d of docRoots) walkShadow(d, 0);
  return (selector) => {
    for (const r of roots) {
      try { const el = r.querySelector(selector); if (el) return el; } catch (e) {}
    }
    return null;
  };
})()`;

/**
 * 在页面中执行「接收查找函数」的表达式，使断言能穿透同源 iframe 与 open shadow root。
 * fnSource 是一个函数表达式源码，签名为 (find, arg) => any。
 */
async function withQuery(page, fnSource, arg) {
  const literal = JSON.stringify(arg === undefined ? null : arg);
  return page.evaluate('(() => { const __find = ' + FIND_SOURCE + '; return (' + fnSource + ')(__find, ' + literal + '); })()');
}

/** 页面内「跨文档计数」辅助源码（函数表达式） */
const COUNT_SOURCE =
  '(find, raw) => { const roots = []; const seen = new Set(); const add = (r) => { if (r && !seen.has(r)) { seen.add(r); roots.push(r); } }; const walkDoc = (doc, depth) => { if (!doc || depth > 4 || seen.has(doc)) return; add(doc); for (const f of doc.querySelectorAll("iframe, frame")) { try { if (f.contentDocument) walkDoc(f.contentDocument, depth + 1); } catch (e) {} } }; const walkShadow = (root, depth) => { if (!root || depth > 4) return; let els; try { els = [...root.querySelectorAll("*")]; } catch (e) { return; } for (const el of els) { if (el.shadowRoot) { add(el.shadowRoot); walkShadow(el.shadowRoot, depth + 1); } } }; walkDoc(document, 0); const docs = roots.slice(); for (const d of docs) walkShadow(d, 0); let n = 0; for (const r of roots) { try { n += r.querySelectorAll(raw).length; } catch (e) {} } return n; }';

export { withQuery, COUNT_SOURCE };
