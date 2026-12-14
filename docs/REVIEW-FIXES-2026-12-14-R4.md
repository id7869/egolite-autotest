# 第四轮复评修复记录（2026-12-14）

> 输入：pi 最终复评（基线 `0f955a9`；判定“2 项必修 + 1 行描述，修完即可 PASS”）
> 结论：两项必修已修复，mock 描述已统一；本轮补了截图/视觉链路单测。

## 1. P1：`page.screenshot({ timeout })` 是非法参数（新引入回归）

**原因**：ego 的 `screenshot` 只接受 `path/fullPage/clip/scale/raw`，`timeout` 会在参数校验阶段直接报错；R3 误把“立即报错”当成“超时生效”，导致：

- `screenshot` 步骤永远 degraded，从不出真图；
- `visual` 断言 100% 失败，`update:true` 也无法建基线；
- 失败取证截图永远为空。

**修复**：

- 新增 `screenshotOptions()`，只保留 ego 支持的 5 个字段；三个调用点统一走它，不再透传 `timeout`；
- `takeScreenshot` 保留 `Promise.race` 兜底（原生调用若阻塞事件循环无法抢占，但不会误判）；
- 会话记忆只在**真实超时/挂起**时置位；`unknown option` 等参数错误不再污染记忆；
- 新增单测：
  - `screenshotOptions` 过滤 `timeout` 等非法字段；
  - `unknown option` 不置 `screenshotUnavailable`；真实超时才置位；
  - 截图返回有效 PNG → `evaluateVisual` 比对通过（模拟窗口可见链路）。

**真机复验（本机窗口不可见）**：截图降级原因已变为 `截图超时（5000ms）`，不再是 `unknown option`；同批第二次 533ms 直接降级。窗口可见时链路由新增单测覆盖。

## 2. P2：`waitForHealthy` 仍会被上一页 console 错误污染（竞态）

**原因**：旧实现只在 `goto()` 返回后清空缓冲；上一页事件可能仍在 ego 队列里，泵（120ms）随后把它收进新缓冲 → 误报 `FRONTEND_MODULE_ERROR`。

**修复**（利用 R3 的 `_receivedAt`）：

- 导航/切页**前**执行 `await resetConsoleErrors(ctx)`：先 `pump.flush()` 排空旧事件，再清空缓冲并推进 `ctx.pageEpoch = Date.now()`；
- `waitForHealthy` 只统计 `_receivedAt >= pageEpoch` 的 console 错误；
- 无显式时间窗的 console 断言（如 `noConsoleErrors`）同样按 `pageEpoch` 过滤。

**回归**：新增 s86–s88（制造旧页 `Cannot find module` → 导航干净页 → `waitForHealthy`），修复前 4/4 稳定失败，修复后通过。

## 3. P3

- `mockRoute` 的 `ego` 描述改为「页面内 fetch/XHR shim（仅 fetch/XHR；静态资源用 blockURLs）」，重新生成 `step-ir.md`；
- 视觉截图失败的错误分类仍为 `TIMEOUT`（retryable），后续可归 `ENVIRONMENT`/`CAPABILITY_UNAVAILABLE`（不阻断）；
- 效果探针每次点击前固定 300ms 基线观察已写入 `step-ir.md` 说明。

## 4. 验证

```
node --test "tests/*.test.mjs"      → 108 passed / 0 failed
node scripts/generic-regression.mjs → 93 步：92 通过 + 1 预期软失败，0 失败
suite-advanced --concurrency 2      → 2/2 passed
node scripts/ci-check.mjs --with-ego → 全绿
```

> 更正 R3 记录：`page.screenshot` 不接受 `timeout`；R3 的“15s→0.7s”是参数被拒的假象，R4 已移除该参数并保留 race 兜底 + 会话记忆。
