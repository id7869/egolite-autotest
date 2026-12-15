# StepIR 参考

> 本文件由 `node scripts/gen-skill-reference.mjs` 从 `src/core/actions.mjs` 与 `src/core/assertions.mjs` 生成，请勿手改。

动作 **85** 个 · 断言 **34** 个。

## 动作

### 导航（navigation）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `goto` | url | — | `page.goto` |
| `reload` | — | — | `page.reload` |
| `goBack` | — | — | `evaluate(history.back())` |
| `goForward` | — | — | `evaluate(history.forward())` |

### 元素交互（element）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `click` | target | button, clickCount | `page.click` |
| `dblclick` | target | — | `page.dblclick` |
| `rightclick` | target | — | `page.click({button:"right"})` |
| `hover` | target | — | `page.hover` |
| `fill` | target, value | — | `page.fill` |
| `clear` | target | — | `page.fill("")` |
| `type` | value | target | `page.keyboard.type` |
| `press` | key | target | `page.press / keyboard.press` |
| `select` | target, value | — | `page.selectOption` |
| `check` | target | — | `page.click + 状态校验` |
| `uncheck` | target | — | `page.click + 状态校验` |
| `focus` | target | — | `page.focus` |
| `blur` | target | — | `evaluate(el.blur())` |
| `scrollIntoView` | target | — | `evaluate(el.scrollIntoView())` |
| `dragTo` | target, targetTo | — | `page.dragAndDrop` |
| `setInputFiles` | target, files | — | `page.setInputFiles` |
| `dispatchEvent` | target, eventType | eventInit | `evaluate(el.dispatchEvent())` |

### 键盘（keyboard）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `keyboardDown` | key | — | `page.keyboard.down` |
| `keyboardUp` | key | — | `page.keyboard.up` |
| `keyboardPress` | key | — | `page.keyboard.press` |
| `keyboardType` | value | — | `page.keyboard.type` |
| `insertText` | value | — | `page.keyboard.insertText` |
| `paste` | value | — | `page.keyboard.paste` |

### 鼠标（mouse）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `mouseMove` | x, y | — | `page.mouse.move` |
| `mouseClick` | x, y | button, clickCount | `page.mouse.click` |
| `mouseDown` | x, y | — | `page.mouse.down` |
| `mouseUp` | x, y | — | `page.mouse.up` |
| `mouseWheel` | deltaX, deltaY | — | `page.mouse.wheel` |
| `tap` | x, y | — | `CDP Input.dispatchTouchEvent` |

### 页面与标签（page）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `newPage` | — | label | `task.newPage` |
| `switchPage` | — | label, active, url | `task.pages / task.tabs` |
| `closePage` | — | label | `page.close` |
| `tabs` | — | — | `task.tabs` |
| `adopt` | — | label, active | `task.adopt` |
| `release` | label | — | `task.release` |
| `screenshot` | — | path, fullPage, clip | `page.screenshot` |
| `snapshot` | — | scope, root | `page.snapshot` |
| `info` | — | — | `page.info` |
| `pdf` | — | path | `CDP Page.printToPDF` |
| `mhtml` | — | path | `CDP Page.captureSnapshot` |

### 等待（wait）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `waitForSelector` | target | state | `page.waitForSelector` |
| `waitForFunction` | expression | — | `page.waitForFunction` |
| `waitForLoadState` | — | state | `page.waitForLoadState` |
| `waitForTimeout` | ms | — | `page.waitForTimeout` |
| `waitForURL` | pattern | — | `page.waitForURL` |
| `waitForResponse` | pattern | — | `page.events() 轮询 Network` |
| `waitForRequest` | pattern | — | `page.events() 轮询 Network` |
| `waitForDownload` | — | saveAs, trigger | `page.waitForEvent("download")` |
| `waitForPopup` | — | — | `page.waitForEvent("popup")` |

### 对话框与弹窗（dialog）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `acceptDialog` | — | promptText | `page.acceptDialog` |
| `dismissDialog` | — | — | `page.dismissDialog` |
| `uploadFileChooser` | files | trigger | `page.waitForFileChooser + setFiles` |

### 网络（network）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `mockRoute` | pattern | status, body, headers | `页面内 fetch/XHR shim（仅 fetch/XHR；静态资源用 blockURLs）` |
| `blockURLs` | patterns | — | `Network.setBlockedURLs + 页面内 fetch/XHR shim` |
| `unmockRoute` | — | — | `清空 shim 规则 + Network.setBlockedURLs([])` |
| `recordNetwork` | — | path | `page.events()` |

### 存储（storage）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `getCookie` | — | — | `evaluate(document.cookie)` |
| `setCookie` | name, value | domain, url, path, httpOnly, secure, sameSite | `CDP Network.setCookie` |
| `clearOrigin` | — | origin, storageTypes | `CDP Storage.clearDataForOrigin` |
| `getLocalStorage` | — | key | `CDP DOMStorage.getDOMStorageItems` |
| `setLocalStorage` | key, value | — | `CDP DOMStorage.setDOMStorageItem` |
| `saveStorageState` | path | — | `cookie + localStorage 组合` |
| `loadStorageState` | path | — | `CDP Network.setCookie + DOMStorage` |

### 仿真（emulate）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `setViewport` | width, height | deviceScaleFactor, mobile | `CDP Emulation.setDeviceMetricsOverride` |
| `setTimezone` | timezoneId | — | `CDP Emulation.setTimezoneOverride` |
| `setLocale` | locale | — | `CDP Emulation.setLocaleOverride` |
| `setUserAgent` | userAgent | — | `CDP Emulation.setUserAgentOverride` |
| `setGeolocation` | latitude, longitude | accuracy | `CDP Emulation.setGeolocationOverride` |
| `setMedia` | media | — | `CDP Emulation.setEmulatedMedia` |
| `setOffline` | offline | — | `CDP Network.emulateNetworkConditions` |
| `setPermission` | permission, setting | origin | `CDP Browser.setPermission` |
| `setClock` | policy | budget | `CDP Emulation.setVirtualTimePolicy` |
| `addInitScript` | source | — | `CDP Page.addScriptToEvaluateOnNewDocument` |

### 代码与人机（code）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `evaluate` | expression | argument | `page.evaluate` |
| `fetch` | url | method, headers, body, timeoutMs, saveAs, expectStatus, maxBodyBytes | `page.fetch` |
| `handoff` | — | reason, timeoutMs | `task.handOff` |
| `waitForControl` | — | timeoutMs | `task.waitForControl` |

### 稳健性（robustness）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `waitForHealthy` | — | errorPatterns, consoleErrorPatterns, captureConsole, readyTarget, readyExpression, minRows, rowSelector, timeoutMs | `page.waitForFunction + page.evaluate` |
| `reloadUntilHealthy` | — | errorPatterns, consoleErrorPatterns, captureConsole, readyTarget, minRows, rowSelector, maxAttempts, timeoutMs | `page.reload + waitForHealthy` |
| `startScreencast` | dir | maxWidth, maxHeight, quality | `CDP Page.startScreencast` |
| `stopScreencast` | — | dir | `CDP Page.stopScreencast + 可选 ffmpeg` |

## 步骤级字段与行为

| 字段 | 作用 |
|---|---|
| `soft: true` | 软断言：失败不中断后续步骤；默认仍让用例判失败，`strictSoft:false` 可仅记录 |
| `blocked` | 依赖未通过的步骤判 blocked；blocked 恒判未通过，不受 `strictSoft:false` 放宽 |
| `dependsOn: ["s1"]` | 依赖同批前序或会话历史步骤；未执行/未通过 → blocked（未知 id 在校验期报 `STEP_DEPENDENCY_UNKNOWN`） |
| `expectation: 0|"文本"` | 断言步骤关联用例预期结果，用于报告覆盖率（仅 assert 步骤） |
| `verify` | 交互效果判定与自动升级 R0→R3；不写时点击类动作使用默认效果探针（DOM/URL/网络/目标状态） |
| `allowNoEffect: true` | 显式允许点击后无任何可观测效果（默认会判 `ACTION_NO_EFFECT`） |
| `timeoutMs` / `ms` | 数字且非负；断言默认 5s、导航 20s |

> `mockRoute` / `blockURLs` 使用页面内 fetch/XHR shim（+ Network 静态资源阻断），启用后**可以继续导航/await fetch**，不会挂死。
> `waitForPopup` 建议「先 click 再等待」；`paste` 在剪贴板不可用时降级 `insertText` 并标记 degraded；`setPermission` 在 ego 0.6.4.33 不可用，会报 `CAPABILITY_UNAVAILABLE`。
> 页面别名（`newPage` 的 `label`）会随会话持久化，跨批次 `switchPage` 仍可用；`visible:false` 等价于隐藏断言。
> 点击默认效果探针只看 DOM/URL/目标状态/原生对话框/新页签（不看网络总量），可用 `effectWindowMs` 调整窗口；确实无效果时可写 `allowNoEffect:true`。
> `screenshot` 支持 `timeoutMs`（默认 5s）；ego 窗口不可见时快速降级，且同一批次后续截图直接降级。CI 可用 `--no-evidence-screenshot` 关闭失败取证截图。

## 断言


统一通过 `{ "action": "assert", "assert": { "kind": ..., "expected": ... } }` 使用。

### 元素（element）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `text` | 是 | string | — | — |
| `exactText` | 是 | string | — | — |
| `value` | 是 | string | — | — |
| `attribute` | 是 | string | — | name |
| `css` | 是 | string | — | property |
| `class` | 是 | string | — | — |
| `visible` | 是 | boolean | — | — |
| `hidden` | 是 | boolean | — | — |
| `attached` | 是 | boolean | — | — |
| `detached` | 是 | boolean | — | — |
| `enabled` | 是 | boolean | — | — |
| `disabled` | 是 | boolean | — | — |
| `checked` | 是 | boolean | — | — |
| `editable` | 是 | boolean | — | — |
| `focused` | 是 | boolean | — | — |
| `inViewport` | 是 | boolean | — | — |
| `count` | 是 | number | — | — |

### 页面（page）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `url` | 否 | string | — | — |
| `title` | 否 | string | — | — |
| `tabActive` | 否 | string | — | — |

### 表格（table）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `row` | 是 | string | — | — |
| `rowCount` | 是 | number | — | — |
| `tableCell` | 是 | string | column | rowKey, exact |
| `rowByKey` | 是 | string | rowKey | exact |

### 网络（network）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `requestMade` | 否 | string | — | withinMs |
| `responseStatus` | 否 | number | — | pattern, withinMs |
| `responseBody` | 否 | string | — | pattern, withinMs |

### 控制台（console）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `noConsoleErrors` | 否 | boolean | — | since |
| `consoleContains` | 否 | string | — | since |

### 业务（business）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `noBusinessError` | 否 | boolean | — | — |
| `businessMessage` | 否 | string | — | — |
| `businessErrorEvidence` | 否 | string | — | pattern, maxEntries |

### 视觉（visual）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `visual` | 否 | object | — | name, maxDiffRatio, threshold, clip, fullPage, update |

### 自定义（custom）

| 断言 | 需要 target | expected 类型 | 必填字段 | 额外字段 |
|---|---|---|---|---|
| `predicate` | 否 | boolean | — | expression, argument |

## 定位族

| by | 说明 | 示例 |
|---|---|---|
| `role` | 无障碍角色 + 名称 | `{ "by": "role", "role": "button", "name": "登录" }` |
| `testid` | data-testid | `{ "by": "testid", "testId": "submit" }` |
| `label` | 表单标签 / aria-label | `{ "by": "label", "text": "用户名" }` |
| `placeholder` | 占位符 | `{ "by": "placeholder", "text": "请输入密码" }` |
| `text` | 可见文本 | `{ "by": "text", "text": "提交", "exact": true }` |
| `alt` / `title` | 属性 | `{ "by": "alt", "text": "logo" }` |
| `css` | CSS 选择器 | `{ "by": "css", "selector": "#submit" }` |
| `xpath` | XPath | `{ "by": "xpath", "selector": "//button" }` |
| `href` | 链接地址 | `{ "by": "href", "href": "/docs" }` |
| `row` | 表格行内 | `{ "by": "row", "table": "#grid", "keyColumn": 0, "key": "缺省账户", "actionBy": "css", "selector": "td:nth-child(2)" }` |
| `candidates` | 多候选（按序尝试） | `{ "candidates": [ { "by": "role", ... }, { "by": "css", ... } ] }` |

## 交互升级

当步骤带 `verify` 且动作未生效时，框架自动升级：

```
R0 语义定位 + DOM 动作
R1 语义定位 + 真实鼠标事件（坐标）
R2 可交互祖先/子元素
R3 键盘（focus + Enter）
```

`verify` 写法：

```json
{ "verify": { "kind": "selector", "target": { "by": "css", "selector": "#result" } } }
{ "verify": { "kind": "text", "target": { "by": "css", "selector": "#status" }, "text": "成功" } }
{ "verify": { "kind": "value", "target": { "by": "css", "selector": "#name" }, "value": "张三" } }
{ "verify": { "kind": "url", "text": "/home" } }
{ "verify": { "kind": "predicate", "expression": "() => window.ready === true" } }
```
