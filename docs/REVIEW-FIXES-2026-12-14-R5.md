# 第五轮（终局）复评修复记录（2026-12-14）

> 输入：pi 第五轮复评（基线 `df6cdfd`；判定仅剩 `waitForHealthy` 跨页误报一项）
> 结论：该项已闭环；12 次独立进程复验 12/12 通过，当前页真实错误仍能被识别。

## 1. 问题

```
goto app → console.error("Cannot find module './p.vue'") → goto plain → waitForHealthy
12 次独立进程：3 次 failed [FRONTEND_MODULE_ERROR]（假阳性 25%）
```

两处根因都在事件泵：

1. `flush()` 在泵正在 drain 时直接返回 → `resetConsoleErrors` 的排空形同虚设；
2. `_receivedAt` 是“到达时间”，迟到的旧页事件时间戳大于 `pageEpoch`，能穿过过滤。

## 2. 修复

- **事件泵改为串行队列**：`flush()` 排在所有在途 drain 之后，再执行一次真正的 `page.events()`；
- **按 CDP 事件顺序处理**：遇到主帧 `Page.frameNavigated` 时清空 console 桶，并把 `navSeq += 1`；
  每个事件标记 `_navSeq`；导航前的 console 事件（同批或缓存中）直接丢弃；
- **导航代际过滤**：`waitForHealthy` 只统计 `_navSeq === 当前代际` 且 `_receivedAt >= pageEpoch` 的 console 错误；
- **导航后 settle**：`waitForHealthy` 先等一个完整泵周期（flush → 120ms → flush），让事件顺序稳定后再判定。

## 3. 验证

```
跨页污染探针（12 个独立进程）：12/12 passed（修复前 3/12 failed）
同页真实 module error：        failed [FRONTEND_MODULE_ERROR]（未过度修正）
通用回归 ×3：                  93 步，92 通过 + 1 预期软失败，0 失败（稳定）
```

新增单测：事件泵主帧导航清空旧 console + `flush` 在途等待（109 项单测全绿）。

## 4. 残余风险

- 若某个 ego 版本把 console 事件**乱序**投递到 `frameNavigated` 之后，仍可能被归到新页；
  `settle` + `navSeq` 已覆盖正常 CDP 顺序，后续如遇到可再加“按 frameId 归属”。
- `waitForHealthy` 每次多约 240ms 的 settle 开销（可接受）。
