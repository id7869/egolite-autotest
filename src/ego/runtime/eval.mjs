/**
 * 页面表达式求值（兼容 ego 的限制）。
 *
 * ego 的 `page.evaluate(fnOrString, argument)`：
 * - 传函数时支持第二个参数；
 * - 传字符串表达式时不接受第二个参数（会抛 “string expression does not accept an argument”）。
 *
 * 本模块统一处理：表达式既可以是函数源码字符串（`() => ...`、`(a) => ...`），
 * 也可以是普通表达式（`document.title`）；有参数时自动内联为立即调用。
 */

/** 判断字符串是否像「函数定义」；立即调用表达式（IIFE）按普通表达式处理 */
function looksLikeFunction(expression) {
  const source = String(expression).trim();
  // 形如 `(() => 1+1)()` / `(function(){...})()`：已经是调用结果，不能再包一层调用
  if (/\)\s*\([^)]*\)\s*;?$/.test(source)) return false;
  return /^(async\s+)?(function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(source);
}

/**
 * 在页面中求值。
 * @param {object} page ego Page
 * @param {string|Function} expression
 * @param {unknown} [argument]
 */
export async function evalWithArg(page, expression, argument) {
  if (typeof expression === 'function') return page.evaluate(expression, argument);

  const source = String(expression);
  if (argument === undefined) {
    return page.evaluate(looksLikeFunction(source) ? `(${source})()` : source);
  }
  const literal = JSON.stringify(argument);
  if (looksLikeFunction(source)) {
    return page.evaluate(`(${source})(${literal})`);
  }
  // 普通表达式：把参数挂到临时变量上求值
  return page.evaluate(`((__arg) => (${source}))(${literal})`);
}

/** 生成等待表达式（供 waitForFunction 使用；ego 的 waitForFunction 接受参数） */
export async function waitForExpression(page, expression, argument, options) {
  if (typeof expression === 'function') return page.waitForFunction(expression, argument, options);
  const source = String(expression);
  return page.waitForFunction(looksLikeFunction(source) ? `(${source})()` : source, undefined, options);
}
