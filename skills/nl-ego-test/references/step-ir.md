# StepIR 参考

> 本文件由 `node scripts/gen-skill-reference.mjs` 从 `src/core/actions.mjs` 与 `src/core/assertions.mjs` 生成，请勿手改。

动作 **77** 个 · 断言 **30** 个。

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
| `switchPage` | label | — | `task.pages` |
| `closePage` | — | label | `page.close` |
| `screenshot` | — | path, fullPage, clip | `page.screenshot` |
| `snapshot` | — | scope | `page.snapshot` |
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
| `waitForDownload` | — | saveAs | `page.waitForEvent("download")` |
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
| `mockRoute` | pattern | status, body, headers | `CDP Fetch.enable + fulfillRequest` |
| `blockURLs` | patterns | — | `CDP Network.setBlockedURLs` |
| `recordNetwork` | — | path | `page.events()` |

### 存储（storage）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `getCookie` | — | — | `evaluate(document.cookie)` |
| `setCookie` | name, value | domain, path, httpOnly, secure, sameSite | `CDP Network.setCookie` |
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
| `handoff` | — | reason, timeoutMs | `task.handOff` |
| `waitForControl` | — | timeoutMs | `task.waitForControl` |

### 稳健性（robustness）

| 动作 | 必填 | 可选 | ego 承载 |
|---|---|---|---|
| `waitForHealthy` | — | errorPatterns, consoleErrorPatterns, captureConsole, readyTarget, readyExpression, minRows, rowSelector, timeoutMs | `page.waitForFunction + page.evaluate` |
| `reloadUntilHealthy` | — | errorPatterns, consoleErrorPatterns, captureConsole, readyTarget, minRows, rowSelector, maxAttempts, timeoutMs | `page.reload + waitForHealthy` |

## 断言

统一通过 `{ "action": "assert", "assert": { "kind": ..., "expected": ... } }` 使用。

### 元素（element）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `text` | 是 | string | — |
| `exactText` | 是 | string | — |
| `value` | 是 | string | — |
| `attribute` | 是 | string | name |
| `css` | 是 | string | property |
| `class` | 是 | string | — |
| `visible` | 是 | boolean | — |
| `hidden` | 是 | boolean | — |
| `attached` | 是 | boolean | — |
| `detached` | 是 | boolean | — |
| `enabled` | 是 | boolean | — |
| `disabled` | 是 | boolean | — |
| `checked` | 是 | boolean | — |
| `editable` | 是 | boolean | — |
| `focused` | 是 | boolean | — |
| `inViewport` | 是 | boolean | — |
| `count` | 是 | number | — |

### 页面（page）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `url` | 否 | string | — |
| `title` | 否 | string | — |

### 表格（table）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `row` | 是 | string | column |
| `rowCount` | 是 | number | — |

### 网络（network）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `requestMade` | 否 | string | withinMs |
| `responseStatus` | 否 | number | pattern, withinMs |
| `responseBody` | 否 | string | pattern, withinMs |

### 控制台（console）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `noConsoleErrors` | 否 | boolean | since |
| `consoleContains` | 否 | string | since |

### 业务（business）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `noBusinessError` | 否 | boolean | — |
| `businessMessage` | 否 | string | — |

### 视觉（visual）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `visual` | 否 | object | name, maxDiffRatio, threshold, clip, fullPage, update |

### 自定义（custom）

| 断言 | 需要 target | expected 类型 | 额外字段 |
|---|---|---|---|
| `predicate` | 否 | boolean | expression, argument |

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

## iframe 内定位

ego 的 `loc=css` / `loc=role` 会自动穿透**同源** iframe，多数情况直接用普通定位即可。
当多个 iframe 有相同元素、需要限定作用域时：

```json
{ "by": "frame", "index": 0, "then": { "by": "role", "role": "button", "name": "提交" } }
{ "by": "frame", "selector": "#pay-frame", "then": { "by": "css", "selector": "#confirm" } }
{ "by": "frame", "name": "report", "then": { "by": "text", "text": "合计" } }
{ "by": "frame", "url": "/report/", "then": { "by": "css", "selector": "h2" } }
```

跨域 iframe 无法访问 `contentDocument`，会报 `FRAME_CROSS_ORIGIN`。

## 视觉基线

```json
{ "id": "v1", "action": "assert", "assert": { "kind": "visual", "name": "home", "update": true } }
{ "id": "v2", "action": "assert", "assert": { "kind": "visual", "name": "home", "maxDiffRatio": 0.001, "threshold": 0.1 } }
```

- 基线目录：默认 `<cwd>/.visual-baselines`，可用 `executeSteps(..., {visualBaselineDir})` 指定
- `update:true` 创建/覆盖基线；未命中基线且未 update → 判失败（不静默通过）
- 失败时产出 `.diff.png`（差异像素标红）
- 尺寸不同直接报 `VISUAL_SIZE_MISMATCH`

## 软断言

```json
{ "id": "s1", "action": "assert", "soft": true, "target": {...}, "assert": {...} }
```

失败不中断后续步骤，结果标 `soft-failed`；用例整体仍判失败（可在报告中单独统计）。
