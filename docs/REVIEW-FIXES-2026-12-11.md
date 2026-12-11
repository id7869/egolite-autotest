# 两份独立评审的修复记录（2026-12-11）

> 输入：
> - pi 工作树评审报告（`d85ec57`，静态通读 + 真机探针；P0 7 条 / P1 10 条 / P2 15 条 + 文档漂移）
> - Codex 测试报告（`d85ec57`，单元 → 集成 → E2E；D1–D10 阻断项 + 中优先级问题）
>
> 本文件记录**在 main 上重做**的修复与验证；不合并另一工作树的 140 项测试分支，按其结论重新实现。

## 1. P0：会产生错误结论的假通过

| # | 缺陷 | 修复 | 验证 |
|---|---|---|---|
| 1 | `role` / `xpath` 断言 100% 失败（`resolveCss` 直接 `querySelector('loc=role:...')`） | 新增 `runtime/mark.mjs`：role/xpath/href 在页面内匹配 → 打 `data-nltest` 标记 → 返回 CSS；断言与动作共用语义 | E2E s56/s57/s58；隐藏元素 + text 族 s60 |
| 2 | `stopOnFailure` 三层传递但执行器收不到 | `execute.mjs` 新增并导出 `buildExecutorInput()`，显式写入 `stopOnFailure`；CLI 增 `--continue` | 单测 `stopOnFailure 与 strictSoft 透传` |
| 3 | 视觉基线缺失被静默判 `passed`；`update:true` 无法覆盖 | 运行时 `missing` 在 Node 侧判失败；`evaluateVisual` 的 `update` 优先返回 `created/updated` 并写盘 | 单测 `视觉：update 覆盖已有基线`；失败时附实际图/差异图 |
| 4 | `mockRoute` 空实现，`Fetch.enable` 后页面挂死 | 实现 `Fetch.requestPaused` 消费循环：按 glob 规则 `fulfillRequest` / `failRequest` / `continueRequest`；新增 `unmockRoute` | E2E s68–s74（mock 生效 + blockURLs 生效 + 关闭） |
| 5 | `newPage/switchPage` 写 `p.label` 毒化 Space | 改为 `ctx.pageAliases` 别名表，绝不改写 ego `Page.label` | E2E s75–s80（new/switch/close 全链路） |
| 6 | `waitForHealthy` 跨页面累积 console 错误 | 导航/重载/切页时清空 `consoleErrors` 与 console 泵缓冲 | 代码路径统一 `resetConsoleErrors()` |
| 7 | 软断言失败不影响判定 | `runTest` 读取 `softFailed`，默认判失败；`strictSoft:false` 可放宽为仅记录 | 单测严格/放宽两态；进阶套件改为显式 `strictSoft:false` |

## 2. P1：语义与错误分类

| 缺陷 | 修复 |
|---|---|
| 多命中被报成 `LOCATOR_NOT_FOUND` | `resolveTarget` 保留 `LOCATOR_AMBIGUOUS`（含命中数），不再降级 |
| hidden/attached/detached 无法用语义定位族断言 | `resolveCss(..., { includeHidden })` + 跨文档标记查询 |
| `check/uncheck` 是纯 toggle | 先读状态；必要时点击；点击后强制校验；失败报 `ACTION_NO_EFFECT` |
| 不写 `verify` 时点击无效果也 passed | 默认效果探针：DOM 变更 / URL / 网络 / 目标状态，1.2s 窗口；可 `allowNoEffect:true` 显式放宽 |
| `waitForPopup` 不可用 | 轮询 `task.pages()` 找非当前页并接管（兼容“点击已打开弹窗”） |
| `paste` / `setPermission` 不可用 | `paste` 降级 `insertText` 并记录 `degraded`；`setPermission` 明确报 `CAPABILITY_UNAVAILABLE` |
| `waitForURL` 子串不生效 | 无通配符时按 `location.href.includes()` 等待 |
| `keyColumn` 传列名静默失效 | 支持表头文本 → 列索引；找不到再回退整行文本 |
| StepIR 校验器空循环 / 类型不校验 | 删除死代码；target/数字字段范围/visual 参数/files 数组全部校验 |
| 资产解析可逃出工作区 | `inferLevelDirs` 支持工作区边界（`_meta.json` / `.git` / 显式 root），到根即停 |
| HTTP 缺 Host/Origin 校验 | 仅接受本机 Host / 本机 Origin；带 body 的写请求强制 `application/json`（阻断 CORS 简单请求） |

## 3. P2 与工程化

- 超时/取消/异常路径清理 `nl-ego-run-*` 临时目录（`executeSteps` 整体 `try/finally`）。
- `report.json` / `session.json` 证据路径脱敏；`session.json` 的 `dir` 存相对名。
- `npm run test:unit` 改为 `node --test "tests/*.test.mjs"`。
- 报告补 `soft-failed` / `retrying` 徽章（不再显示“异常”）。
- 会话：活跃上限（默认 8，超出 429 `SESSION_LIMIT`）；服务重启后从 `runs/<id>/session.json` 恢复只读会话；快照透传 `AbortSignal`。
- 夹具上传路径改 `$FIXTURES` 令牌；套件地址改 `$SITE_BASE`；CI 使用动态端口，不再抢 4183。
- 套件 `hooks` 正式生效（`runSuite` 合并 `suite.hooks`）。
- 未知变量不再静默执行：残留 `{{...}}` 报 `UNRESOLVED_VARIABLE`。
- 补 `LICENSE`（MIT）。
- 单测临时目录清理；Ubuntu CI 的 skill 自检在无 ego 时降级为提示；ego job 统一跑 `ci-check --with-ego`。

## 4. 文档收口

- 能力数字统一：**80 动作 / 30 断言 / 12 定位族 / 14 错误分类 / 100 项单测**。
- `step-ir.md` 由生成器重新生成，消除漂移。
- 错误分类新增 `BUSINESS_RULE` 的实际产生规则；`CLASSIFY` 与文档一致。

## 5. 验证结果

```
node --test "tests/*.test.mjs"      → 100 passed / 0 failed
node scripts/generic-regression.mjs → 83 步：82 通过 + 1 预期软失败（0 失败）
node src/cli.mjs suite suite-advanced.json --concurrency 2 → 2/2
node scripts/ci-check.mjs --with-ego → 全绿
```

> 说明：`s54` 是**故意**的软断言失败用例（验证“软失败不中断后续步骤”）；严格模式下它会让用例失败，进阶套件用 `strictSoft:false` 验证“不中断”语义。
