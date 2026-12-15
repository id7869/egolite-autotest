# ego 原生能力矩阵与充分利用设计方案

> 调研对象：ego lite 官方 Skill Guide（`ego-browser skill`，guide v2.2.1，2026-10-16；本机安装 0.6.4.33）
> 对照对象：本框架动作 80 / 断言 30 的契约与 `src/ego/runtime` 实现
> 真实测试依据：2026-12-14「资信开户」实跑（`runs/zixin-20261214/sess_mxmwz5aq_1/report.html`）
> 边界：只使用 ego lite 官方 API 与 CDP，不修改 ego 安装目录，不引入私有补丁。

---

## 0. 结论摘要

1. 框架**已经用到了** ego 的核心执行底座：`taskSpace`、`page.goto/snapshot/click/fill/press`、`mouse/keyboard`、`page.events`、`page.cdp`、`handOff/waitForControl`。
2. 但 ego 原生还有一批**高价值能力未被利用**：
   - **TaskSpace 生命周期**：`listTaskSpaces` / `claimTaskSpace` / `takeOverTaskSpace`（决定会话重启、人工接管后的续跑）；
   - **Tabs 与所有权**：`task.tabs()`（active/openedBy）、`adopt`、`release`、`userPage()`（决定多标签、用户接管页、BPM 跨系统）；
   - **原生选择器引擎**：snapshot ref `@21`、`loc=role/css/href`、`text=`、Playwright 子集（`:has-text`、`:text-is`、`>> nth`、`name*=`）、**shadow root 搜索**、动作级"可交互祖先/兼容控件"解析；
   - **动作回执**：`receipt.popups` / `receipt.dialog`（比框架自研效果探针更可靠）；
   - **`page.fetch()`**：页面内认证 fetch（同源 cookie/CORS），可承载测试数据准备、清理、业务证据、会话校验；
   - **`page.info()`**、`snapshot({scope:"subtree",root:"@ref"})`、`full_page`；
   - **FileChooser 的 `result.dialog`**、下载 `saveAs` 生命周期。
3. 本框架当前有 **37% 的步骤退化为 `evaluate`**、`ACTION_NO_EFFECT` 假阴性、页面切换需每批手工 `switchPage`、服务重启后会话只读，这些都能通过"原生优先"改造显著收敛。

---

## 1. 能力矩阵（ego 原生 × 框架现状）

图例：✅ 已用；⚠️ 部分使用/语义有偏差；❌ 未使用；P0/P1/P2 = 建议优先级。

### 1.1 TaskSpace 与生命周期

| ego 原生能力 | 框架现状 | 真实测试证据/影响 | 建议 | 优先级 |
|---|---|---|---|---|
| `taskSpace(name\|id)` | ✅ 按 spaceName 重附着 | 24 批次跨进程重附着成功 | 保留 | — |
| `listTaskSpaces()` | ✅（恢复/接管按 ownership 解析） | 服务重启后无法判断 space 仍归 agent 还是 user，只能把落盘会话标 `finished` 只读 | 服务启动时枚举并按名称匹配 | P0 |
| `claimTaskSpace(id)` | ✅（finish({keep}) 后 resume/claim） | `finish({keep})` 后无法继续该 space | 会话 resume 入口支持 claim | P1 |
| `takeOverTaskSpace(id)` | ✅（接管恢复） | handoff 后按文档应以 takeOver 恢复；代码只 `taskSpace(name)`，恢复路径与官方指南不一致 | 接管恢复改用 takeOverTaskSpace | P0 |
| `task.handOff()` | ✅ | 未走到 BPM 验证码，链路未实测 | 补集成测试 | P1 |
| `task.waitForControl()` | ✅ | 未实测 | 补集成测试 | P1 |
| `finish({keep})` | ✅（keepPages，alias 解析 + finishError） | 用户页/保留页语义无法表达 | 会话 API 增加 keepPages | P1 |
| `ownership` 状态 | ❌ | 无法审计"当前谁在控制 space" | 写入会话状态机与报告 | P1 |

### 1.2 Pages / Tabs / 所有权

| ego 原生能力 | 框架现状 | 影响 | 建议 | 优先级 |
|---|---|---|---|---|
| `task.pages()` | ✅ | 只能看到 managed pages | 保留 | — |
| `task.tabs()`（label/active/openedBy） | ✅（`tabs` 动作 + 会话 activePage） | 找不到"当前活动标签"；本次每批都要手工 `switchPage`（24 次） | 批次开始按 active tab 附着；记录活动页 | P0 |
| `task.adopt(page)` | ✅（`adopt` 动作 + 接管恢复） | 用户接管后新开/未管理标签无法操作（BPM 场景必需） | 支持 adopt 未管理 tab | P0 |
| `task.release(label)` | ✅（`release` 动作，agent 页拒绝并给明确错误） | 无法把用户来源页面交还用户 | 增加 release 动作/API | P2 |
| `task.userPage()` | ✅（接管恢复） | handoff 后定位用户页面的官方方式 | 接管恢复后用 userPage | P1 |
| `task.page(label)` | ✅（统一走 pages()/tabs()，不再兜底） | 误判页面存在 | 统一以 `pages()/tabs()` 结果为准 | P0 |
| `page.close()` | ✅ | — | 保留 | — |
| `openedBy` 判定 | ✅（release 守卫；关闭策略仍按 agent 页） | 无法区分 agent/user 页面，存在误关风险 | 仅关闭 agent-created | P1 |

### 1.3 观察与快照

| ego 原生能力 | 框架现状 | 影响 | 建议 | 优先级 |
|---|---|---|---|---|
| `page.snapshot()` | ✅ | 首轮 20 次快照，全量树输出大 | 默认交互/可见节点模式 | P1 |
| `snapshot({scope:"full_page"})` | ⚠️ 仅透传 scope | 折叠区元素可能被漏判 | 目标不在视口时自动 full_page | P1 |
| `snapshot({scope:"subtree",root:"@ref"})` | ✅ | 无法按 iframe/大区块缩小快照 | Target 增加 frame/subtree | P1 |
| `page.info()` | ✅（`info` 动作） | 对话框/页面状态需额外 evaluate | 用于 dialog/popup 判定 | P1 |
| `page.events()` | ✅ | 会话级时间线已实现（console/network/dialog，限量合并） | 保留 | — |
| 动作回执 `receipt.popups/dialog` | ✅（效果判定第一信号） | 效果探针靠自研 DOM 判据，出现 `ACTION_NO_EFFECT` 假阴性 | 回执作为第一优先级效果证据 | P0 |
| `page.url()/title()` | ✅ | — | 保留 | — |

### 1.4 定位与选择器

| ego 原生能力 | 框架现状 | 影响 | 建议 | 优先级 |
|---|---|---|---|---|
| snapshot ref `@21` / `ref=21` | ✅（Target.ref，动作专用） | 无 role/loc 的节点（如 `button [ref=52]`）只能 evaluate | Target 支持 `ref`，同文档内优先用 ref | P0 |
| `loc=css:` / `loc=role:` / `loc=href:` | ⚠️ 仅 css 直通；role 走框架 mark | 绕开 ego 原生 role 名称计算与可交互解析 | **原生优先**：先交 ego 解析，失败再 mark | P0 |
| `text=` / `xpath=` / `css=` | ⚠️ 部分 | 同上 | 原生优先 | P0 |
| Playwright 子集（`:has-text`、`:text-is`、`>> nth`、`name*=`） | ✅（nth/nameContains/hasText） | "资信开户申请 vs 批量"歧义只能手写 DOM | Target 支持 `nth`、`nameContains`、`hasText` | P0 |
| shadow root 搜索（CSS 原生支持嵌套 open shadow root） | ✅（mark/query/COUNT/check/fill 遍历 open shadow root） | 微前端/组件库 shadow DOM 场景直接失效 | 原生优先；mark 兜底遍历 shadowRoot | P1 |
| 动作级"可交互祖先/唯一兼容控件"解析 | ⚠️ 框架先 mark 成具体元素，可能丢失原生解析 | wrapper 场景 fill/press 失败 | 允许把原始语义 locator 交给 ego | P1 |
| 歧义规则（同文档 actionable 唯一） | ⚠️ 自研"可见即命中"计数 | `LOCATOR_AMBIGUOUS` 与原生语义不一致 | 统一按原生歧义规则；再叠加 exact/nth | P0 |
| iframe 穿透 | ⚠️ 自研走 iframe 文档 | 与原生"顶层优先再 frame"策略不同 | 保留兜底，优先原生 | P2 |

### 1.5 交互 / 输入 / 文件

| ego 原生能力 | 框架现状 | 影响 | 建议 | 优先级 |
|---|---|---|---|---|
| click/dblclick/hover/dragAndDrop/fill/select/press/focus | ✅ | — | 保留，补回执采集 | — |
| `waitForFileChooser` + `chooser.setFiles`（`result.dialog`） | ✅ 基本使用 | `setInputFiles` 在重渲染后偶发不触发；未处理 result.dialog | 上传统一适配器：fileChooser 优先、重解析 input | P0 |
| `setInputFiles` | ✅ | 同上 | 作为稳定 input 的快路径 | P0 |
| `waitForEvent("download")` + `saveAs` | ✅（含 `trigger`：先 arm 再点击） | — | 保留 | — |
| `waitForEvent("popup")` | ✅（+ pages/tabs/adopt 兜底） | `waitForPopup` 轮询 pages，看不到 unmanaged tab | 改用事件 + tabs/adopt | P0 |
| acceptDialog/dismissDialog | ✅ | — | 保留 | — |
| `page.evaluate` | ⚠️ 37% 步骤使用 | 可重放性差 | 定位/断言原生化后收敛 | P0 |
| `page.fetch`（认证 fetch，CORS 生效） | ✅（`fetch` 动作） | 数据准备/清理、业务证据、会话校验缺失 | 新增 `fetch` 动作与断言支撑 | P1 |
| `page.cdp` | ✅ 35 处 | 原始 CDP 会使 ref 失效 | 文档化：CDP 后重新快照 | P1 |
| `task.cdp` | ⚠️ 仅 Browser.setPermission | Target/Browser 级命令缺口 | 明确 page/task CDP 分工 | P2 |

### 1.6 控制台 / 诊断 / 证据

| ego 原生能力 | 框架现状 | 影响 | 建议 | 优先级 |
|---|---|---|---|---|
| `egoAutomated.disable` + `Runtime.enable` | ✅ | 能抓到导航期模块错误 | 保留 | — |
| console 事件流 | ⚠️ 批次内 | 跨批次错误时间线丢失 | 会话级时间线持久化 | P0 |
| network 事件 + `Network.getResponseBody` | ⚠️ 仅失败证据/断言 | 业务失败只有 toast，无接口响应 | 业务证据包：最近相关请求/响应 | P1 |
| `page.fetch` 拉 bundle/chunk | ❌ | 模块缺失只能人工 curl 复核 | 自动取证：缺失模块证据 | P2 |
| `page.evaluate` 安全超时语义（`executionStopped`/`mayHaveLateEffects`） | ❌ 未透出 | 超时后可能误判页面状态 | 结果记录该字段并提示 reload | P1 |
| 截图 15s 问题 | ✅ 重试+降级 | — | 保留 | — |
| `EGO_PAGE_UNRESPONSIVE` / `EGO_PAGE_EVALUATION_TIMED_OUT` | ⚠️ 归入通用 TIMEOUT | 无法区分"页面挂起"与"等待超时" | 错误分类细化 | P1 |

### 1.7 存储 / 身份 / 环境

| ego 原生能力 | 框架现状 | 影响 | 建议 | 优先级 |
|---|---|---|---|---|
| `document.cookie`（非 httpOnly） | ✅ | — | 保留 | — |
| CDP `Network.setCookie` | ✅ | — | 保留 | — |
| DOMStorage 读写 | ✅ | — | 保留 | — |
| `Storage.clearDataForOrigin` | ✅ | — | 保留 | — |
| httpOnly cookie 读取 | ❌ ego 原生禁止 | 存储态不完整 | 身份校验改用页面/`page.fetch` | — |
| Space 间 cookie 不隔离 | ❌ 框架未处理 | 本次直接复用已登录"郑雪梅"，跳过登录步骤 | per-case profile/存储态策略 | P1 |
| `saveStorageState/loadStorageState` | ⚠️ 自研（cookie+localStorage） | 无法覆盖 httpOnly | 文档化边界；配 `page.fetch` 校验 | P1 |

### 1.8 交互安全与纪律

| ego 规则 | 框架现状 | 建议 |
|---|---|---|
| 不用新 TaskSpace 恢复卡死任务 | ⚠️ 服务重启即新建会话 | 先 list/takeOver 原 space，失败才新建 |
| `task.page(label)` 总是 truthy | ❌ 未规避 | 统一用 pages/tabs 结果判断 |
| ref 会因导航/重渲染/原始 CDP 失效 | ⚠️ 未在产物中标记 | 快照 epoch + locator 失效检测 |
| `evaluate` 无 timeout 选项 | ⚠️ 未透出安全字段 | 记录 `executionStopped`/`mayHaveLateEffects` |
| 用户页受保护，`keep:[]` 不会关闭 | ⚠️ 未建模 | openedBy/keep/release 建模 |

---

## 2. 设计原则

1. **Native-first**：ego 原生能稳定完成的（选择器解析、交互、回执、tab、fetch、文件、CDP），框架不重复造轮子。
2. **Semantic-only-where-needed**：框架只保留 ego 没有的语义层——业务断言、表格 DSL、期望追踪、缺陷/阻塞语义、报告。
3. **安全边界不绕过**：不读 httpOnly cookie、不做 profile 级清空、不用新 space 恢复、不猜验证码。
4. **契约增量**：只追加字段/动作/断言，不破坏既有 80/30 契约。
5. **证据可审计**：每个原生回执、解析路径、最终定位、网络/console 时间线都进产物。

---

## 3. 目标架构

```
L3 用例语义    NL → StepIR → 期望/缺陷/阻塞 → 报告
                 ↑
L2 证据        会话级 console/network 时间线 · 截图/快照 · 业务证据包 · bundle 取证
                 ↑
L1 内核        原生优先定位 · 动作回执 · 效果探针 · 等待策略 · 页面/标签编排
                 ↑
L0 原生底座    TaskSpace/Page/Tabs/CDP/FileChooser/Fetch/Storage （ego lite）
```

---

## 4. 关键设计

### 4.1 原生优先定位内核（P0）

**Target v2 扩展（增量）**

```json
{
  "ref": "@21",
  "by": "role",
  "role": "button",
  "name": "新增",
  "nameContains": true,
  "nth": 0,
  "frame": { "name": "main" },
  "candidates": [ ... ]
}
```

**解析顺序**

1. `ref` 存在且同文档代际未失效 → 直接交给 ego 动作（`@21`）。
2. 构造 ego 原生选择器：`loc=role:button[name="新增"]`、`loc=css:...`、`text="..."`、`xpath=...`；`nth` 用 `>> nth=N`；`nameContains` 用 `[name*="..."]`。
3. 原生未命中 → 框架 mark 兜底（现有逻辑），并扩展 **shadowRoot 遍历**。
4. 原生命中多个 → 按 `exact/nth/row key` 收紧；仍歧义才报 `LOCATOR_AMBIGUOUS`。
5. 成功后记录 **effectiveLocator**（实际生效的选择器/ref）到步骤结果，供 promote 固化与自愈。

**收益**：`role=button name=新增`、vxe 右键菜单、`资信开户申请 vs 批量` 这类问题优先由 ego 处理；`evaluate` 兜底比例目标 <10%。

### 4.2 动作回执与效果探针（P0）

原生动作返回值（receipt）纳入 `record.receipt`，效果判定顺序：

1. `receipt.dialog` / `receipt.popups`
2. URL 变化（`page.url()`）
3. `waitForSelector` / `waitForFunction`（Web-First）
4. DOM MutationObserver（窗口可配）
5. `page.events()`：dialog / network / 新页
6. popper/panel 可见性、`aria-expanded`

只有全部无信号且未声明 `allowNoEffect` 才判 `ACTION_NO_EFFECT`。

**收益**：消除本次"点击实际生效却判无效果"的假阴性；`waitForTimeout` 可由条件等待替代（本次固定等待占执行时间约一半）。

### 4.3 页面/标签与所有权（P0）

- 批次开始：`tabs()` → 选 `active` tab；若 unmanaged 且属于当前任务 → `adopt`。
- `switchPage` 支持 label、URL 匹配、active（userPage 用于接管恢复路径，不是 switchPage 参数）。
- `openedBy` 决定是否可关闭；用户页 `release` 交还。
- 会话持久化 **activePage** 与页面角色（shell/child/bpm），批次自动附着，去掉 24 次手工 switchPage。
- `waitForPopup` 已改为 arm `waitForEvent('popup')` + `pages()/tabs()`/adopt 兜底。

### 4.4 会话续跑与 handoff 状态机（P0/P1）

```
created → running ⇄ waiting_human(agentDelegatedToUser)
                ↘ error/finished
```

- 服务启动：`listTaskSpaces()` 按名称匹配：
  - `ownership=agent` → `taskSpace(id)` 续跑；
  - `agentDelegatedToUser` → 用户确认后 `takeOverTaskSpace(id)` + `userPage()`/`adopt`；
  - `user` → 需显式 claim。
- `finish({keep})` 暴露 keepPages；用户页不关闭。
- handoff：`handOff()` → 记录接管原因/截图（脱敏）→ 用户确认 → `takeOverTaskSpace` → 校验身份/页面就绪 → 继续。
- **禁止**用新 space 恢复卡死任务（遵循官方指南）。

### 4.5 认证 API 通道 `page.fetch`（P1）

新增动作：

```json
{ "action": "fetch", "url": "/api/...", "method": "GET", "saveAs": null,
  "timeoutMs": 10000, "expectStatus": 200 }
```

用途：
- **测试数据生命周期**：find-or-create、清理、幂等；
- **业务证据**：业务断言失败时附最近相关请求/响应；
- **身份/会话校验**："我是谁"、登录态有效性；
- **环境/版本探测**：build 号、灰度配置。

注意：运行在页面内，受浏览器 CORS 约束；响应体需脱敏后入产物。

### 4.6 附件/下载统一适配（P0）

- 上传：`waitForFileChooser` 先 arm，再触发点击；`chooser.setFiles`；处理 `result.dialog`。
- 稳定 input 才用 `setInputFiles`；重渲染后重新解析。
- 上传后核验：行出现、"待上传→已上传"状态、数量/分类。
- 附件矩阵：用例声明必需分类；UI 缺入口 → `systemDefect`，附证据（本次"其他材料"即此类）。
- 下载：`waitForDownload` 必须带 `trigger`（框架先 arm `waitForEvent("download")` 再点击），`saveAs` 到绝对路径，记录 url/filename；仅“上一步已点击”无法捕获下载。

### 4.7 快照策略（P1）

- 默认按 ego 视口快照；`full_page` / `only_within_viewport` / `subtree(root:@ref)` 可选（ego 不接受 `viewport` 字面值）。
- `readyTarget` 不在视口时自动 `full_page` 复核（"below the fold"提示）。
- 记录文档 epoch；原始 CDP/导航后 ref 失效，自动重新快照。

### 4.8 断言、期望与缺陷语义（P0/P1）

- **表格 DSL**：按表头名定位列、按多列键定位行、单元格值、行数/小计；vxe 固定列按 `rowid` 去重。
- **业务证据**：`businessMessage/noBusinessError` 失败时附最近 XHR/fetch 的 URL/状态/响应体。
- **期望闭环**：用例 `预期结果` → 断言引用；报告输出"已验证/未验证/被阻塞"覆盖率。
- **blocked**：步骤依赖/上游失败 → `blocked` + `blockedBy`，不误判为失败。
- **缺陷台账**：`systemDefect` 聚合（本次两项：主壳模块缺失、附件缺其他材料）；`knownDefect` 预期失败不污染通过率。
- **会话级时间线**：console/network/dialog/popup 跨批次合并。

### 4.9 证据与安全（P1）

- （计划）`FRONTEND_MODULE_ERROR` 自动用 `page.fetch` 拉 app.js/chunk，检索缺失模块并附摘录。
- `evaluate` 超时透出 `executionStopped/mayHaveLateEffects`，提示可能需 reload。
- 错误分类细化：`EGO_PAGE_UNRESPONSIVE` / `EGO_PAGE_EVALUATION_TIMED_OUT` 独立类别。
- 凭据引用：`{{secret:NAME}}` 从本机密钥库/env 注入，执行期替换、产物脱敏（StepIR/报告/session.json/promote 计划均不落明文）。
- 接管截图若含敏感信息，入库前脱敏或排除。

---

## 5. 契约增量清单（只增不改）

| 类别 | 增量 |
|---|---|
| Target | `ref`、`nth`、`nameContains`、`hasText`、`frame` |
| 动作 | `tabs`、`adopt`、`release`、`fetch`、`info`（共 5 个，80→85） |
| 快照 | `scope: full_page\|only_within_viewport\|subtree` + `root` |
| 断言 | `tableCell`（表头列+行键）、`rowByKey`、`tabActive`、`businessErrorEvidence`（约 4 个，30→34） |
| 结果字段 | `receipt`、`effectiveLocator`、`blocked`、`blockedBy`（已实现）；`systemDefectId`、逐步 `evidence.timeline`（计划，当前为 `session.timeline`） |
| 会话 API | `resume`、`takeover`、`keepPages`、`activePage` |
| Promote | 脱敏（已实现；支持 secrets/secretsFile/sessionId 复用会话内存 secrets；未提供时对含值步骤返回 warning）；前缀固化、plan 元数据（计划） |

---

## 6. 分阶段路线

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **P0** | 原生优先定位 + 回执效果探针 + tabs/adopt/active page + 会话接管恢复 | 重跑资信开户：`evaluate` 步骤 <10%；0 次 `ACTION_NO_EFFECT` 假阴性；批次无需手工 switchPage |
| **P1** | `page.fetch` + 上传适配 + secret refs + 会话级时间线 + 业务证据包 | 数据准备/清理可脚本化；凭据零明文；送审失败自动附接口响应 |
| **P2** | 表格 DSL + 期望闭环 + blocked/缺陷台账 + 报告聚合 | 预期结果覆盖率 100% 可追溯；被阻塞步骤不再计失败 |
| **P3** | promote 脱敏/部分固化 + 环境/版本感知 + 报告可读性 | 阻断流程可固化通过前缀；报告含版本与缺陷清单 |

---

## 7. 原生限制与风险

1. **httpOnly cookie 不可读**（ego 原生禁止）：存储态只能部分恢复，身份校验改用页面/`page.fetch`。
2. **Space 不隔离 cookie**：需 per-case profile/存储态策略，避免本次"复用已登录身份"的隐式依赖。
3. **ref 失效**：导航、重渲染、原始 CDP 后 ref 失效；必须重新快照。
4. **`page.evaluate` 无 timeout 选项**：长任务需 bounded call，并记录 `executionStopped`/`mayHaveLateEffects`。
5. **截图 15s 问题**：保持重试一次 + 降级，勿在不可见窗口反复截图。
6. **`task.page(label)` 总是 truthy**：存在性判断必须走 `pages()/tabs()`。
7. **`page.fetch` 受 CORS 限制**：跨域接口需同源代理或改用标准 Node fetch（无 cookie）。
8. **用户页保护**：`finish({keep:[]})` 不会关闭用户/未知来源 tab；关闭策略必须以 `openedBy` 为准。

---

## 8. 附录：原生 API 使用清单

| TaskSpace API | 状态 |
|---|---|
| `spaceId/name/ownership` | ✅（ownership 用于恢复/接管） |
| `pages()` | ✅ |
| `tabs()` | ✅ |
| `page(label)` | ✅（不再作为存在性判断） |
| `userPage()` | ✅（接管/claim 后选取页面） |
| `newPage()` | ✅ |
| `adopt()` | ✅ |
| `release()` | ✅（agent 页守卫） |
| `waitForControl()` | ✅（未实测：需真人接管） |
| `handOff()` | ✅（未实测：需真人接管） |
| `finish({keep})` | ✅ |
| `cdp()` | ✅ |

| Page API | 状态 |
|---|---|
| `url/title/label/targetId/openedBy` | ✅ |
| `info()` | ✅ |
| `snapshot()` | ✅（scope/root） |
| `screenshot()` | ✅ |
| `goto/reload/waitForURL/waitForSelector/waitForLoadState/waitForFunction/waitForTimeout` | ✅ |
| `click/dblclick/hover/dragAndDrop/fill/selectOption/focus/press/setInputFiles` | ✅ |
| `waitForFileChooser` | ✅ |
| `acceptDialog/dismissDialog` | ✅ |
| `mouse.*` / `keyboard.*` | ✅ |
| `evaluate` | ✅ |
| `fetch` | ✅ |
| `cdp` | ✅ |
| `events` | ✅ |
| `waitForEvent("download")` | ✅ |
| `waitForEvent("popup")` | ✅（+ pages/tabs 兜底） |
| `close()` | ✅ |

---

*本设计不改变 ego lite 安装与官方协议；所有新增能力均落在官方 TaskSpace/Page/CDP 能力之上。*
