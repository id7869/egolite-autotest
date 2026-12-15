/**
 * 断言词表（框架契约）。
 *
 * 全部按「Web-First」语义实现：轮询直到满足或超时；失败信息含 expected/actual/定位器。
 * 与具体前端无关。
 */

export const ASSERTION_GROUPS = {
  element: '元素',
  page: '页面',
  table: '表格',
  network: '网络',
  console: '控制台',
  business: '业务',
  custom: '自定义',
  visual: '视觉',
};

/**
 * 断言元数据。
 * - target: 是否需要定位器
 * - expected: 期望值类型
 */
export const ASSERTIONS = {
  // ---------------------------------------------------------------- 元素
  text: { group: 'element', target: true, expected: 'string', compare: 'contains' },
  exactText: { group: 'element', target: true, expected: 'string', compare: 'equals' },
  value: { group: 'element', target: true, expected: 'string', compare: 'equals' },
  attribute: { group: 'element', target: true, expected: 'string', compare: 'equals', optional: ['name'] },
  css: { group: 'element', target: true, expected: 'string', compare: 'equals', optional: ['property'] },
  class: { group: 'element', target: true, expected: 'string', compare: 'contains' },
  visible: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  hidden: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  attached: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  detached: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  enabled: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  disabled: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  checked: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  editable: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  focused: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  inViewport: { group: 'element', target: true, expected: 'boolean', compare: 'equals' },
  count: { group: 'element', target: true, expected: 'number', compare: 'equals' },

  // ---------------------------------------------------------------- 页面
  url: { group: 'page', target: false, expected: 'string', compare: 'contains' },
  title: { group: 'page', target: false, expected: 'string', compare: 'contains' },

  // ---------------------------------------------------------------- 表格
  row: { group: 'table', target: true, expected: 'string', compare: 'equals' },
  rowCount: { group: 'table', target: true, expected: 'number', compare: 'equals' },
  /** 按表头名定位列 + 多列键定位行，断言单元格值（vxe 固定列按 rowid 去重） */
  tableCell: {
    group: 'table',
    target: true,
    expected: 'string',
    compare: 'contains',
    required: ['column'],
    optional: ['rowKey', 'exact'],
  },
  /** 按多列键定位行，断言整行文本包含 expected */
  rowByKey: {
    group: 'table',
    target: true,
    expected: 'string',
    compare: 'contains',
    required: ['rowKey'],
    optional: ['exact'],
  },
  /** 断言当前活动标签的标题包含 expected */
  tabActive: { group: 'page', target: false, expected: 'string', compare: 'contains' },

  // ---------------------------------------------------------------- 网络
  requestMade: { group: 'network', target: false, expected: 'string', compare: 'pattern', optional: ['withinMs'] },
  responseStatus: { group: 'network', target: false, expected: 'number', compare: 'equals', optional: ['pattern', 'withinMs'] },
  responseBody: { group: 'network', target: false, expected: 'string', compare: 'contains', optional: ['pattern', 'withinMs'] },

  // ---------------------------------------------------------------- 控制台
  noConsoleErrors: { group: 'console', target: false, expected: 'boolean', compare: 'equals', optional: ['since'] },
  consoleContains: { group: 'console', target: false, expected: 'string', compare: 'contains', optional: ['since'] },

  // ---------------------------------------------------------------- 业务
  noBusinessError: { group: 'business', target: false, expected: 'boolean', compare: 'equals' },
  businessMessage: { group: 'business', target: false, expected: 'string', compare: 'contains' },
  /** 业务断言失败时附带最近相关请求/响应（URL/状态码/响应体摘要）作为证据 */
  businessErrorEvidence: {
    group: 'business',
    target: false,
    expected: 'string',
    compare: 'contains',
    optional: ['pattern', 'maxEntries'],
  },

  // ---------------------------------------------------------------- 视觉
  visual: { group: 'visual', target: false, expected: 'object', compare: 'equals', optional: ['name', 'maxDiffRatio', 'threshold', 'clip', 'fullPage', 'update'] },

  // ---------------------------------------------------------------- 自定义
  predicate: { group: 'custom', target: false, expected: 'boolean', compare: 'equals', optional: ['expression', 'argument'] },
};

/**
 * 软断言包装：断言失败不中断，记录后继续。
 * 在 StepIR 中用 `{ "action": "assert", "soft": true, ... }` 表达。
 */
export const SOFT_ASSERTION_NOTE = 'soft 断言失败不中断执行，但会让用例判为失败（可在 run options 中放宽）';

export const ASSERTION_KINDS = Object.keys(ASSERTIONS);

/** 通用比较器 */
export function compareAssertion(kind, actual, expected, options = {}) {
  const meta = ASSERTIONS[kind];
  if (!meta) return { ok: false, reason: `未知断言：${kind}` };

  switch (meta.compare) {
    case 'equals':
      if (meta.expected === 'boolean') {
        return { ok: Boolean(actual) === (expected === true || expected === 'true') };
      }
      if (meta.expected === 'number') {
        return { ok: Number(actual) === Number(expected) };
      }
      return { ok: String(actual ?? '') === String(expected ?? '') };
    case 'contains':
      return { ok: String(actual ?? '').includes(String(expected ?? '')) };
    case 'pattern': {
      const text = String(actual ?? '');
      const pattern = String(expected ?? '');
      try {
        return { ok: new RegExp(pattern).test(text) };
      } catch {
        return { ok: text.includes(pattern) };
      }
    }
    default:
      return { ok: String(actual ?? '') === String(expected ?? '') };
  }
}
