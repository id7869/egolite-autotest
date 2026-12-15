/**
 * 动作词表（框架契约）。
 *
 * 这是框架的「动作事实来源」：StepIR 校验、执行器分发、文档生成都以此为准。
 * 与具体前端无关；具体用例只使用其中子集。
 *
 * 纪律：
 * - 每个动作必须能落到 ego lite 官方原生 API 或 CDP（不引入私有补丁）；
 * - 新增动作只能追加，不改既有语义；
 * - `requires` 声明必填字段，`optional` 声明可选字段。
 */

/** 动作分组（用于报告/文档分类） */
export const ACTION_GROUPS = {
  navigation: '导航',
  element: '元素交互',
  keyboard: '键盘',
  mouse: '鼠标',
  page: '页面与标签',
  wait: '等待',
  dialog: '对话框与弹窗',
  network: '网络',
  storage: '存储',
  emulate: '仿真',
  code: '代码与人机',
  robustness: '稳健性',
};

/**
 * 动作元数据。
 * - ego: 官方承载（人可读）
 * - requires/optional: StepIR 字段约束
 */
export const ACTIONS = {
  // ---------------------------------------------------------------- 导航
  goto: { group: 'navigation', ego: 'page.goto', requires: ['url'] },
  reload: { group: 'navigation', ego: 'page.reload', requires: [] },
  goBack: { group: 'navigation', ego: 'evaluate(history.back())', requires: [] },
  goForward: { group: 'navigation', ego: 'evaluate(history.forward())', requires: [] },

  // ---------------------------------------------------------------- 元素交互
  click: { group: 'element', ego: 'page.click', requires: ['target'], optional: ['button', 'clickCount'] },
  dblclick: { group: 'element', ego: 'page.dblclick', requires: ['target'] },
  rightclick: { group: 'element', ego: 'page.click({button:"right"})', requires: ['target'] },
  hover: { group: 'element', ego: 'page.hover', requires: ['target'] },
  fill: { group: 'element', ego: 'page.fill', requires: ['target', 'value'] },
  clear: { group: 'element', ego: 'page.fill("")', requires: ['target'] },
  type: { group: 'element', ego: 'page.keyboard.type', requires: ['value'], optional: ['target'] },
  press: { group: 'element', ego: 'page.press / keyboard.press', requires: ['key'], optional: ['target'] },
  select: { group: 'element', ego: 'page.selectOption', requires: ['target', 'value'] },
  check: { group: 'element', ego: 'page.click + 状态校验', requires: ['target'] },
  uncheck: { group: 'element', ego: 'page.click + 状态校验', requires: ['target'] },
  focus: { group: 'element', ego: 'page.focus', requires: ['target'] },
  blur: { group: 'element', ego: 'evaluate(el.blur())', requires: ['target'] },
  scrollIntoView: { group: 'element', ego: 'evaluate(el.scrollIntoView())', requires: ['target'] },
  dragTo: { group: 'element', ego: 'page.dragAndDrop', requires: ['target', 'targetTo'] },
  setInputFiles: { group: 'element', ego: 'page.setInputFiles', requires: ['target', 'files'] },
  dispatchEvent: { group: 'element', ego: 'evaluate(el.dispatchEvent())', requires: ['target', 'eventType'], optional: ['eventInit'] },

  // ---------------------------------------------------------------- 键盘
  keyboardDown: { group: 'keyboard', ego: 'page.keyboard.down', requires: ['key'] },
  keyboardUp: { group: 'keyboard', ego: 'page.keyboard.up', requires: ['key'] },
  keyboardPress: { group: 'keyboard', ego: 'page.keyboard.press', requires: ['key'] },
  keyboardType: { group: 'keyboard', ego: 'page.keyboard.type', requires: ['value'] },
  insertText: { group: 'keyboard', ego: 'page.keyboard.insertText', requires: ['value'] },
  paste: { group: 'keyboard', ego: 'page.keyboard.paste', requires: ['value'] },

  // ---------------------------------------------------------------- 鼠标
  mouseMove: { group: 'mouse', ego: 'page.mouse.move', requires: ['x', 'y'] },
  mouseClick: { group: 'mouse', ego: 'page.mouse.click', requires: ['x', 'y'], optional: ['button', 'clickCount'] },
  mouseDown: { group: 'mouse', ego: 'page.mouse.down', requires: ['x', 'y'] },
  mouseUp: { group: 'mouse', ego: 'page.mouse.up', requires: ['x', 'y'] },
  mouseWheel: { group: 'mouse', ego: 'page.mouse.wheel', requires: ['deltaX', 'deltaY'] },
  tap: { group: 'mouse', ego: 'CDP Input.dispatchTouchEvent', requires: ['x', 'y'] },

  // ---------------------------------------------------------------- 页面
  newPage: { group: 'page', ego: 'task.newPage', requires: [], optional: ['label'] },
  switchPage: { group: 'page', ego: 'task.pages / task.tabs', requires: [], optional: ['label', 'active', 'url'] },
  closePage: { group: 'page', ego: 'page.close', requires: [], optional: ['label'] },
  /** 列出全部标签（含未管理）：label/active/openedBy/title/url */
  tabs: { group: 'page', ego: 'task.tabs', requires: [] },
  /** 接管一个未管理/用户来源标签（按 label 或 active 匹配） */
  adopt: { group: 'page', ego: 'task.adopt', requires: [], optional: ['label', 'active'] },
  /** 把用户/未知来源标签交还用户（不关闭）；agent 创建的标签请用 closePage 关闭 */
  release: { group: 'page', ego: 'task.release', requires: ['label'] },
  screenshot: { group: 'page', ego: 'page.screenshot', requires: [], optional: ['path', 'fullPage', 'clip'] },
  snapshot: { group: 'page', ego: 'page.snapshot', requires: [], optional: ['scope', 'root'] },
  info: { group: 'page', ego: 'page.info', requires: [] },
  pdf: { group: 'page', ego: 'CDP Page.printToPDF', requires: [], optional: ['path'] },
  mhtml: { group: 'page', ego: 'CDP Page.captureSnapshot', requires: [], optional: ['path'] },

  // ---------------------------------------------------------------- 等待
  waitForSelector: { group: 'wait', ego: 'page.waitForSelector', requires: ['target'], optional: ['state'] },
  waitForFunction: { group: 'wait', ego: 'page.waitForFunction', requires: ['expression'] },
  waitForLoadState: { group: 'wait', ego: 'page.waitForLoadState', requires: [], optional: ['state'] },
  waitForTimeout: { group: 'wait', ego: 'page.waitForTimeout', requires: ['ms'] },
  waitForURL: { group: 'wait', ego: 'page.waitForURL', requires: ['pattern'] },
  waitForResponse: { group: 'wait', ego: 'page.events() 轮询 Network', requires: ['pattern'] },
  waitForRequest: { group: 'wait', ego: 'page.events() 轮询 Network', requires: ['pattern'] },
  waitForDownload: { group: 'wait', ego: 'page.waitForEvent("download")', requires: [], optional: ['saveAs', 'trigger'] },
  waitForPopup: { group: 'wait', ego: 'page.waitForEvent("popup")', requires: [] },

  // ---------------------------------------------------------------- 对话框
  acceptDialog: { group: 'dialog', ego: 'page.acceptDialog', requires: [], optional: ['promptText'] },
  dismissDialog: { group: 'dialog', ego: 'page.dismissDialog', requires: [] },
  uploadFileChooser: { group: 'dialog', ego: 'page.waitForFileChooser + setFiles', requires: ['files'], optional: ['trigger'] },

  // ---------------------------------------------------------------- 网络
  mockRoute: { group: 'network', ego: '页面内 fetch/XHR shim（仅 fetch/XHR；静态资源用 blockURLs）', requires: ['pattern'], optional: ['status', 'body', 'headers'] },
  blockURLs: { group: 'network', ego: 'Network.setBlockedURLs + 页面内 fetch/XHR shim', requires: ['patterns'] },
  unmockRoute: { group: 'network', ego: '清空 shim 规则 + Network.setBlockedURLs([])', requires: [] },
  recordNetwork: { group: 'network', ego: 'page.events()', requires: [], optional: ['path'] },

  // ---------------------------------------------------------------- 存储
  getCookie: { group: 'storage', ego: 'evaluate(document.cookie)', requires: [] },
  setCookie: { group: 'storage', ego: 'CDP Network.setCookie', requires: ['name', 'value'], optional: ['domain', 'url', 'path', 'httpOnly', 'secure', 'sameSite'] },
  clearOrigin: { group: 'storage', ego: 'CDP Storage.clearDataForOrigin', requires: [], optional: ['origin', 'storageTypes'] },
  getLocalStorage: { group: 'storage', ego: 'CDP DOMStorage.getDOMStorageItems', requires: [], optional: ['key'] },
  setLocalStorage: { group: 'storage', ego: 'CDP DOMStorage.setDOMStorageItem', requires: ['key', 'value'] },
  saveStorageState: { group: 'storage', ego: 'cookie + localStorage 组合', requires: ['path'] },
  loadStorageState: { group: 'storage', ego: 'CDP Network.setCookie + DOMStorage', requires: ['path'] },

  // ---------------------------------------------------------------- 仿真
  setViewport: { group: 'emulate', ego: 'CDP Emulation.setDeviceMetricsOverride', requires: ['width', 'height'], optional: ['deviceScaleFactor', 'mobile'] },
  setTimezone: { group: 'emulate', ego: 'CDP Emulation.setTimezoneOverride', requires: ['timezoneId'] },
  setLocale: { group: 'emulate', ego: 'CDP Emulation.setLocaleOverride', requires: ['locale'] },
  setUserAgent: { group: 'emulate', ego: 'CDP Emulation.setUserAgentOverride', requires: ['userAgent'] },
  setGeolocation: { group: 'emulate', ego: 'CDP Emulation.setGeolocationOverride', requires: ['latitude', 'longitude'], optional: ['accuracy'] },
  setMedia: { group: 'emulate', ego: 'CDP Emulation.setEmulatedMedia', requires: ['media'] },
  setOffline: { group: 'emulate', ego: 'CDP Network.emulateNetworkConditions', requires: ['offline'] },
  setPermission: { group: 'emulate', ego: 'CDP Browser.setPermission', requires: ['permission', 'setting'], optional: ['origin'] },
  setClock: { group: 'emulate', ego: 'CDP Emulation.setVirtualTimePolicy', requires: ['policy'], optional: ['budget'] },
  addInitScript: { group: 'emulate', ego: 'CDP Page.addScriptToEvaluateOnNewDocument', requires: ['source'] },

  // ---------------------------------------------------------------- 代码与人机
  evaluate: { group: 'code', ego: 'page.evaluate', requires: ['expression'], optional: ['argument'] },
  /** 页面内认证 fetch（同源 cookie/CORS）；用于数据准备/清理、业务证据、身份校验 */
  fetch: {
    group: 'code',
    ego: 'page.fetch',
    requires: ['url'],
    optional: ['method', 'headers', 'body', 'timeoutMs', 'saveAs', 'expectStatus', 'maxBodyBytes'],
  },
  handoff: { group: 'code', ego: 'task.handOff', requires: [], optional: ['reason', 'timeoutMs'] },
  waitForControl: { group: 'code', ego: 'task.waitForControl', requires: [], optional: ['timeoutMs'] },

  // ---------------------------------------------------------------- 稳健性（前端无关）
  /**
   * 等待页面「健康」：可选检查渲染错误标记 / 关键元素出现 / 数据行出现。
   * 用于 SPA / 微前端 / 懒加载页面的加载时序问题。
   */
  waitForHealthy: {
    group: 'robustness',
    ego: 'page.waitForFunction + page.evaluate',
    requires: [],
    optional: ['errorPatterns', 'consoleErrorPatterns', 'captureConsole', 'readyTarget', 'readyExpression', 'minRows', 'rowSelector', 'timeoutMs'],
  },
  /**
   * 重试一个「加载类」动作直到健康：内部重跑 goto/reload 或点击 trigger。
   * 与步骤级 retries 不同，它针对「页面已打开但内容未就绪」。
   */
  reloadUntilHealthy: {
    group: 'robustness',
    ego: 'page.reload + waitForHealthy',
    requires: [],
    optional: ['errorPatterns', 'consoleErrorPatterns', 'captureConsole', 'readyTarget', 'minRows', 'rowSelector', 'maxAttempts', 'timeoutMs'],
  },
  /** 视频取证：开始录屏帧（Page.startScreencast），帧写入 dir */
  startScreencast: {
    group: 'robustness',
    ego: 'CDP Page.startScreencast',
    requires: ['dir'],
    optional: ['maxWidth', 'maxHeight', 'quality'],
  },
  /** 停止录屏，写 manifest；有 ffmpeg 时自动合成 mp4/webm */
  stopScreencast: {
    group: 'robustness',
    ego: 'CDP Page.stopScreencast + 可选 ffmpeg',
    requires: [],
    optional: ['dir'],
  },
};

export const ACTION_NAMES = Object.keys(ACTIONS);

/** 断言是特殊动作：统一由 assert 动作承载，kind 决定语义 */
export const ASSERT_ACTION = 'assert';
