# 第三轮复评修复记录（2026-12-14）

> 更正：ego 的 `page.screenshot` **不接受 `timeout` 参数**；R3 中的截图提速是参数被拒的假象，R4 已移除该参数并保留 race 兜底。详见 [`REVIEW-FIXES-2026-12-14-R4.md`](REVIEW-FIXES-2026-12-14-R4.md)。

> 输入：pi 第三轮复评（基线 `6faa743`；R2 的 P1 全部通过，P2 中 1 项失效）
> 原则：仍在 main 上修，逐条真机探针复现后再改。

## 1. P2：`since` / `withinMs` 是空操作（本轮唯一实质失效）

**原因**：ego 的 `Runtime.consoleAPICalled` 事件不带 `timestamp`，`readConsole` 取到 `0` 后过滤条件被短路。

**修复**：事件泵在事件入泵时记录 `_receivedAt`（毫秒）；console 断言统一用该时间做时间窗（`since` / `withinMs`），不再依赖 CDP 时间戳。

**探针（决定性）**：

```
console.error('VERY-OLD-ERR') → 等 2500ms
assert consoleContains withinMs:1                 → failed  ✅（旧事件被排除）
assert noConsoleErrors   withinMs:1               → passed  ✅
assert consoleContains since:'2099-01-01'          → failed  ✅
```

## 2. P2：效果探针受页面自身定时器干扰

**原因**：MutationObserver 观察整棵 `documentElement`，页面轮询/时钟/toast 的变更会被算作点击效果。

**修复**：点击前先观察 300ms，把页面自身变更的节点记入基线 `WeakSet`；点击后只统计**基线之外节点**的变更。URL / 目标状态判定保持不变。

**探针**：

```
静态页 + setInterval(100ms) 改文本 → click h1   failed ACTION_NO_EFFECT  ✅（不再误判）
同一计时器页 + 真实提交按钮      → click → 状态断言 passed            ✅（不误杀）
```

## 3. P2：截图失败取证代价高

**修复**：

- `page.screenshot` 传入 `timeout`（默认 5s），并把 `Promise.race` 作为兜底；
- 会话级记忆：一旦截图超时，本批后续截图立即降级，不再每次重试；
- 新增 `--no-evidence-screenshot`（CLI）与 `evidenceScreenshot:false`（API），CI/失败多时可直接关闭失败取证截图。

**探针**：显式 `screenshot` 步骤由 **15039ms** 降到 **731ms**（随后同批第二次 533ms 直接降级）。

> 说明：若某些 ego 版本忽略 `timeout` 选项，原生调用可能仍阻塞事件循环；此时会话记忆保证每批最多付一次代价，CI 可用 `--no-evidence-screenshot` 完全规避。

## 4. P3

| 项 | 修复 |
|---|---|
| mock/block/unmock 的「ego 承载」仍写 CDP Fetch | `actions.mjs` 改为「页面内 fetch/XHR shim」/「Network.setBlockedURLs + shim」，重新生成 `step-ir.md` |
| mock 能力收窄未说明 | 生成文档明确「仅 fetch/XHR；静态资源用 blockURLs；文档导航不 mock」 |
| 回归 `s68n/s71n` 硬编码 4183 | 改为 `$SITE_BASE`，与其它步骤一致 |
| mock 注入脚本累积 | 每次 `applyMockRules` 先 `removeScriptToEvaluateOnNewDocument` 再注入，保留单个 identifier |
| 效果探针残余弱点 | 若真实效果恰好落在基线节点上可能漏判；可用 `verify` / `allowNoEffect` 显式控制 |

## 5. 验证

```
node --test "tests/*.test.mjs"      → 105 passed / 0 failed
node scripts/generic-regression.mjs → 90 步：89 通过 + 1 预期软失败，0 失败
suite-advanced --concurrency 2      → 2/2 passed
node scripts/ci-check.mjs --with-ego → 全绿
```

新增单测：console 时间窗（`withinMs` / `since`）、事件泵接收时间戳。
