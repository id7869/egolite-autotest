/** 页面内「跨文档查找」辅助：主文档 + 同源 iframe（含嵌套） */
const FIND_SOURCE = `(function () {
  const docs = [];
  const walk = (doc, depth) => {
    if (!doc || depth > 4 || docs.includes(doc)) return;
    docs.push(doc);
    for (const f of doc.querySelectorAll('iframe, frame')) {
      try { if (f.contentDocument) walk(f.contentDocument, depth + 1); } catch (e) {}
    }
  };
  walk(document, 0);
  return (selector) => {
    for (const d of docs) {
      try { const el = d.querySelector(selector); if (el) return el; } catch (e) {}
    }
    return null;
  };
})()`;

/**
 * 在页面中执行「接收查找函数」的表达式，使断言能穿透同源 iframe。
 * fnSource 是一个函数表达式源码，签名为 (find, arg) => any。
 */
async function withQuery(page, fnSource, arg) {
  const literal = JSON.stringify(arg === undefined ? null : arg);
  return page.evaluate('(() => { const __find = ' + FIND_SOURCE + '; return (' + fnSource + ')(__find, ' + literal + '); })()');
}

/** 页面内「跨文档计数」辅助源码（函数表达式） */
const COUNT_SOURCE =
  '(find, raw) => { let n = 0; const seen = new Set(); const collect = (doc) => { if (seen.has(doc)) return; seen.add(doc); n += doc.querySelectorAll(raw).length; for (const f of doc.querySelectorAll("iframe, frame")) { try { if (f.contentDocument) collect(f.contentDocument); } catch (e) {} } }; collect(document); return n; }';

export { withQuery, COUNT_SOURCE };
