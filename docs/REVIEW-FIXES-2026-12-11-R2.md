# 第二轮复评修复记录（2026-12-14）

> 输入：pi 复评报告（基线 `87681f1`，逐条真机复现 + 新代码对抗探针）
> 原则：仍在 main 上重做，不合并另一工作树；每条先补可复现的回归/探针，再修。

## 1. P1

### 1.1 mockRoute / blockURLs 启用后导航死锁（回归）

**原因**：CDP `Fetch.enable` 暂停所有请求，靠 60ms 定时器 `Fetch.continueRequest`；而 `goto`/`evaluate` 在飞行中时 `page.cdp()` 无法派发，主文档请求永远等不到放行。

**修复**：彻底移除 CDP Fetch 拦截，改为**页面内 shim**：

- 覆盖 `window.fetch` 与 `XMLHttpRequest`，命中规则同步返回 mock/拒绝；未命中直接走原生实现；
- 规则通过 `Page.addScriptToEvaluateOnNewDocument` 注入，导航后仍生效；
- `blockURLs` 额外用 `Network.setBlockedURLs` 覆盖静态资源；
- 不再暂停任何真实请求，导航/`await fetch` 都不死锁。

**验证**：回归新增 `mock → goto`、`blockURLs → goto` 两步（s68n/s71n）；独立探针 `mock → evaluate(await fetch)` 通过。

### 1.2 默认效果探针不确定（flaky）

**原因**：探针把「事件泵里 network 事件总数增加」当作效果，浏览器扩展/后台请求会随机命中，同一动作两次结论不同。

**修复**：删除网络分支，只保留**本次动作的确定性信号**：DOM 变更、URL 变化、目标元素状态/存在性；窗口默认 1.2s，可用 `effectWindowMs` 调整。

**验证**：静态页 `plain.html` 连续两次点击 `h1` 均稳定 `ACTION_NO_EFFECT`；回归 90 步仍全绿。

## 2. P2

| 问题 | 修复 | 验证 |
|---|---|---|
| 页面别名只在单进程内有效 | 别名以 `{alias: ego label}` 持久化到会话；`executeSteps` 接收 `pageAliases`，执行器输出回写 | 真机跨批次探针：批1 `newPage(label:'second')` → 批2 `switchPage('second')` 通过；单测覆盖透传 |
| `visible:false` 隐藏元素报 NOT_FOUND | `includeHidden` 增加 `visible && expected===false` | 回归 s60v（hidden + text + visible:false） |
| 资产边界仅在显式 root 时生效 | 边界顺序：显式 root → `.git`/`_meta.json` → cwd（用例位于其下）；**无边界只取 1 级并告警**；CLI 增 `--root` | 单测：无边界时不上溯、`ASSET_NOT_FOUND` |
| 单测临时目录泄漏 | `server.test.mjs` 统一 `after()` 清理；`visual-parallel.test.mjs` 清理报告目录 | 跑 3 次单测，`nl-ego-test-*` / `nl-ego-report-*` 无新增 |
| `SESSION_LIMIT` 返回 400 | `statusOf` 映射 429 | 代码路径 |
| `evaluate` 的 IIFE 被二次调用 | `looksLikeFunction` 识别立即调用表达式，按普通表达式求值 | 单测：`(() => 1+1)()` / `(function(){})()` / 箭头函数 |
| `since` / `withinMs` 未实现 | console 断言按 CDP 时间戳过滤（businessMessage 为当前 DOM，天然即时） | 代码路径 |
| `row.column` 契约矛盾 | 从 `optional` 移除（校验器要求必填） | 契约一致性 |
| `markBy` 跨文档不一致 | `label` / `xpath` 改为遍历主文档 + 同源 iframe | 代码路径 |
| `checkAction` iframe 读不到 | 读取/点击兜底均跨文档查询 | 代码路径 |
| 死代码 | 删除 `markBySelector`、`STEP_STATUSES`（及上一轮已删的 `resolveScope`/`baselinePath`/`listWorkspaceAssets`） | `node --check` + 单测 |

## 3. 文档收口

- 数字统一：**80 动作 / 30 断言 / 12 定位族 / 14 错误分类 / 103 项单测 / 90 步回归**。
- `GETTING-STARTED` 的 S1-3 skill 交付改为已完成；S0-4 数字同步。
- `step-ir.md` 重新生成，补充 mock/block、效果探针、别名、`visible:false` 的行为说明。

## 4. 验证

```
node --test "tests/*.test.mjs"      → 103 passed / 0 failed
node scripts/generic-regression.mjs → 90 步：89 通过 + 1 预期软失败，0 失败
suite-advanced --concurrency 2      → 2/2 passed
node scripts/ci-check.mjs --with-ego → 全绿
```

真机探针（报告重点路径）：

```
mock → goto                              passed（不再 20s 超时）
blockURLs → goto                         passed
mock → evaluate(await fetch('/mock-api')) passed
click h1（静态页）两次                   均 ACTION_NO_EFFECT（确定性）
跨批次 switchPage(alias)                 passed
```
