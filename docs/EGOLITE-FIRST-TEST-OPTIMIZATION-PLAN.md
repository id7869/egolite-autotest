# ego 首次测试框架优化方案（汇总）

> 汇总范围：skill 接入 → 资信开户真实测试 → 四问复盘 → ego 原生能力调研 → 能力矩阵设计
> 依据：2026-12-14 真实执行 `runs/zixin-20261214/sess_mxmwz5aq_1/report.html`（干净会话）与 `sess_mxmv6jd0_1`（首轮全量）
> 配套文档：[`EGO-NATIVE-CAPABILITY-MATRIX.md`](./EGO-NATIVE-CAPABILITY-MATRIX.md)（ego 原生能力逐项矩阵与详细设计）
> 边界：只使用 ego lite 官方原生 API 与 CDP，不修改 ego 安装目录，不引入私有补丁。

---

## 0. 执行摘要

### 0.1 结论

1. **skill 编排基本成立**：预检 → 读用例 → 建会话 → 逐步 StepIR → 错误分类修正 → finish/report 全链路跑通；缺口在 `promote` 固化与 human handoff（未走到）未验证。
2. **ego 原生底座成立**：执行全部落在 `taskSpace`/`Page`/`mouse`/`keyboard`/`page.events`/CDP 上，未魔改 ego；但 ego 原生还有一批高价值能力（TaskSpace 所有权、Tabs/adopt、原生选择器、动作回执、`page.fetch`、`page.info`、subtree 快照等）未被利用。
3. **框架真实优势**：错误分类（`FRONTEND_MODULE_ERROR` 等）、失败证据、业务断言、Space 跨进程重附着、零依赖 API 客户端。
4. **框架真实短板**：企业组件（Element Plus / vxe-table）语义定位不稳、效果探针假阴性、页面上下文不记忆、服务重启会话只读、凭据/附件/会话级证据无内建机制。
5. **真实用例结论**：资信开户在当前部署**无法端到端通过**，根因是两项系统缺陷（主壳微应用模块缺失、附件缺「其他材料」上传入口）叠加一项数据状态（遗留临时单据阻塞新增）；框架侧的问题主要是"识别到了，但表达/续跑/固化能力不足"。

### 0.2 关键 KPI（干净会话实测 → 目标）

| 指标 | 实测基线 | 目标 |
|---|---|---|
| `evaluate` 兜底步骤占比 | 54/147 = **36.7%** | ≤ 10% |
| `ACTION_NO_EFFECT` 假阴性 | ≥ 1 次（新增按钮） | 0 |
| 手工 `switchPage` 次数 | 24 次 | 0（自动 active page） |
| 固定 `waitForTimeout` 占执行时间 | 88s / 173s = **50.9%** | ≤ 20% |
| 服务重启后会话续跑 | 不支持（恢复为只读 `finished`） | 支持原 space 续跑 |
| 凭据明文入产物 | 机制缺失（本次靠已登录规避） | 0 |
| 用例预期结果覆盖率 | 手工总结 | 100% 可追溯 |
| 阻塞步骤语义 | 无 `blocked` | 全部标注 `blockedBy` |
| 系统缺陷聚合 | 仅单步 `systemDefect` | 报告按缺陷聚合 |
| `promote` 固化 | 阻断时不可用 | 支持通过前缀固化 |

---

## 1. 真实测试复盘

### 1.1 执行概况

| 项目 | 值 |
|---|---|
| 用例 | 业务中台/资信中心/资信开户（15 步 / 2 条预期） |
| 最终干净会话 | `sess_mxmwz5aq_1`：147 步 / 24 批次 / 执行器 173s（墙钟 555s，含 Agent 思考与工具往返） |
| 首轮全量会话 | `sess_mxmv6jd0_1`：238 步 / 56 批次 / 墙钟 1815s（含大量诊断） |
| 结果分布（最终会话） | 通过 141 / 软失败 1 / 失败 5 |
| 关键动作分布 | `evaluate` 54、`switchPage` 24、`waitForTimeout` 35、`assert` 17、`fill` 4、`click` 1、`mouseClick` 5 |

### 1.2 用例结果

| 用例步骤 | 结果 | 说明 |
|---|---|---|
| 1 登录中台 | ✅（跳过真实登录） | 复用已登录会话（郑雪梅），暴露身份隔离缺口 |
| 2 打开资信开户申请 | ⚠️ 系统缺陷 | 主壳微应用路由 `Cannot find module './views/credit-center/creditManage/firstCreditOpenApply.vue'`；`isGray=0/1` 均复现；绕行 `child-credit-center` 子应用可打开 |
| 3 点新增 | ✅ | `role=button name=新增` 曾 `ACTION_NO_EFFECT`，改 DOM click 生效 |
| 4 填客户回车 | ✅（业务拦截） | 「该客户…有临时、待审批或审批不通过的单据，不允许新增」 |
| 5–6 额度/细单 | ✅ 数据核验 | 遗留临时单据数据与用例一致：总正式额度 100000 / 天数 360；细单缺省账户 20000 / 100 |
| 7 附件上传 | ✅（有缺陷） | 3 份附件已上传；附件窗口缺「其他附件/其他材料」分类 |
| 8 送审 | ❌ 业务规则拦截 | 「开户送审失败:该客户…需要上传其他材料…」UI 无入口 → 送审无法完成 |
| 9–10 BPM 审批 | ⏸ 阻塞 | 送审未成功，无审批任务；且 BPM 验证码需 handoff |
| 11–13 查询开户申请 | ❌ 预期 1 未达成 | 单据仍为「临时/初始状态」，非「审批通过」 |
| 14–15 当前资信综合查询 | ❌ 预期 2 未达成 | 按客户过滤后 0 条（账户未开户） |

### 1.3 系统缺陷清单（非框架问题）

| # | 缺陷 | 证据 |
|---|---|---|
| DEF-1 | 主壳微应用模块缺失 | `FRONTEND_MODULE_ERROR` + console stack；`app.js` 上下文映射无 creditManage 视图；子应用直连正常 |
| DEF-2 | 附件分类缺「其他材料」 | 附件树仅 全部/客户资信调查表/医疗机构许可证/事业单位法人证书；送审提示必须上传其他材料 |
| DEF-3 | 遗留临时单据阻塞新增 | 总单 `2130222656321449986`（临时/初始状态），数据与用例一致 |
| DEF-4 | 「程序已发布新版本」遮罩 | 遮挡菜单/表格点击，需先点刷新 |

### 1.4 框架表现

**优势（实测有效）**
- 错误分类：`FRONTEND_MODULE_ERROR`、`NETWORK`、`LOCATOR_AMBIGUOUS`、`LOCATOR_NOT_FOUND`、`ACTION_NO_EFFECT`、`ASSERTION_MISMATCH`、`TIMEOUT` 均准确命中，修复方向明确。
- 失败证据：snapshot/console/network/interactive/截图自动落盘，可直接给开发。
- 业务断言：`businessMessage` 精确命中「不允许新增」「开户送审失败…」。
- 会话模型：24 批次跨进程按 Space 重附着成功，页面别名可跨批次。
- 产物：`steps.jsonl` + `report.html/json` + evidence 可审计。

**劣势（实测暴露）**
- 语义定位在企业组件上不稳：37% 步骤退化为 `evaluate`。
- 效果探针假阴性：点击实际生效却判 `ACTION_NO_EFFECT`。
- 页面上下文不记忆：每批需手工 `switchPage`。
- 服务重启会话只读：无法续跑，只能新建会话重做。
- 凭据无引用机制：硬边界要求"不落 StepIR 字面量"，但会话 API 只接受字面值且会持久化 `submittedSteps`。
- 附件引用在会话路径不可用：`{{附件:}}` 仅 suite 侧解析；`setInputFiles` 对重渲染 input 偶发失效。
- 报告平铺：无阶段分组、无 `blocked`、无缺陷聚合、无预期覆盖率。

### 1.5 效率画像

| 观察 | 数据 | 原因 |
|---|---|---|
| 固定等待主导 | 35 步 / 88s，占执行时间 50.9% | 未用条件等待/回执判定 |
| 探测成本高 | `evaluate` 54 步 | 语义定位失败后手工 DOM 探查 |
| 批次开销 | 24 批次 | 每批新起 ego 进程；无 active page 记忆 |
| 重启返工 | 2 次服务重启 | 会话不可续跑，重建会话重跑 |
| 墙钟与执行时间差 | 555s vs 173s | Agent 思考/工具往返为主，非框架执行本身 |

> 结论：**框架执行本身不是主要瓶颈**；瓶颈在"定位/判效/页面上下文/会话韧性"，以及 Agent 为弥补这些缺口而做的探测。

---

## 2. 问题清单（能力视角）

> 每条：问题 → 影响 → ego 原生承载。详细矩阵见配套文档。

### A. 定位与交互

| # | 问题 | 实测证据 | ego 原生承载 |
|---|---|---|---|
| A1 | 企业组件语义定位不稳（role/label/text） | `role=button name=新增` 无效果；`role=link name=附件` 未命中；`资信开户申请` 歧义 | `@ref`、`loc=role/css/href`、`text=`、Playwright 子集（`nth`、`name*=`）、shadow root 搜索 |
| A2 | 效果探针假阴性 | 点击实际生效判 `ACTION_NO_EFFECT` | 动作回执 `receipt.popups/dialog`、`page.info()`、`waitForSelector/Function`、MutationObserver |
| A3 | 表格/树/弹窗组件适配缺失 | vxe 固定列副本、radio 不响应 DOM click、附件树/查询面板手写 DOM | snapshot + evaluate + 真实鼠标（R1） |
| A4 | 上传控件不稳定 | `setInputFiles` 一次未触发；`uploadFileChooser` 成功 | `waitForFileChooser` + `chooser.setFiles`（含 `result.dialog`） |

### B. 断言与结果语义

| # | 问题 | 实测证据 | ego 原生承载 |
|---|---|---|---|
| B1 | 表格断言太弱 | 预期 1/2 全靠手写 `predicate` | evaluate/snapshot（框架自研 DSL） |
| B2 | 预期结果未闭环 | 解析了 2 条预期，报告无验证状态 | 断言能力已有，缺数据模型 |
| B3 | 无 `blocked` 状态 | 第 9–15 步只能不提交，报告显示 `failed` | 框架语义 |
| B4 | 缺陷未聚合 | `systemDefect:true` 仅单步；DEF-1/DEF-2 无台账 | 框架语义 |
| B5 | `promote` 能力不足 | 阻断时不可固化；无脱敏/前缀固化 | 框架语义 |

### C. 会话、环境与身份

| # | 问题 | 实测证据 | ego 原生承载 |
|---|---|---|---|
| C1 | 会话重启不可续跑 | 服务重启 → 只读 `finished` | `listTaskSpaces`、`claimTaskSpace`、`takeOverTaskSpace` |
| C2 | 页面上下文不记忆 | 24 次手工 `switchPage` | `task.tabs()`（active/openedBy）、`adopt`、`userPage()` |
| C3 | 多系统/多标签编排弱 | 中台主壳 + 子应用 + BPM 三页面 | `newPage`/`tabs`/`adopt` |
| C4 | 身份/存储隔离缺失 | 复用已登录「郑雪梅」，跳过登录 | storage state、`clearOrigin`、`page.fetch` 身份校验 |
| C5 | 环境/版本感知缺失 | 新版遮罩、`isGray` 变体、bundle 版本 | `goto/reload`、evaluate、CDP Network |

### D. 数据、证据与人机

| # | 问题 | 实测证据 | ego 原生承载 |
|---|---|---|---|
| D1 | 测试数据生命周期缺失 | 遗留临时单据阻塞新增；附件遗留 | `page.fetch` + UI 动作 + 前置/清理钩子 |
| D2 | 业务证据不足 | 送审失败只有 toast，无接口响应 | `page.events` + `Network.getResponseBody` + `page.fetch` |
| D3 | 会话级时间线缺失 | console/network 仅批次内 | `page.events` 持久化合并 |
| D4 | handoff 闭环未验证 | 代码恢复仅 `taskSpace`，未用 `takeOverTaskSpace` | `handOff`/`waitForControl`/`takeOverTaskSpace` |
| D5 | 系统缺陷证据半自动 | 人工 curl app.js 复核模块缺失 | `page.fetch` 拉 bundle/chunk |
| D6 | 凭据机制违背硬边界风险 | 会话 API 只接受字面值并持久化 | 框架层 secret 注入 + 脱敏 |

---

## 3. 优化总体设计

### 3.1 设计原则

1. **Native-first**：ego 原生能稳定完成的（选择器解析、交互、回执、tabs、fetch、文件、CDP），框架不重复造轮子。
2. **Semantic-only-where-needed**：框架只保留 ego 没有的语义层——业务断言、表格 DSL、期望追踪、缺陷/阻塞语义、报告。
3. **安全边界不绕过**：不读 httpOnly cookie、不做 profile 级清空、不用新 space 恢复卡死任务、不猜验证码。
4. **契约增量**：只追加字段/动作/断言，不破坏既有 80 动作 / 30 断言。
5. **证据可审计**：原生回执、解析路径、最终定位、网络/console 时间线全部入产物。

### 3.2 目标架构

```
L3 用例语义    NL → StepIR → 期望/缺陷/阻塞 → 报告
                 ↑
L2 证据        会话级 console/network 时间线 · 截图/快照 · 业务证据包 · bundle 取证
                 ↑
L1 内核        原生优先定位 · 动作回执 · 效果探针 · 等待策略 · 页面/标签编排
                 ↑
L0 原生底座    TaskSpace/Page/Tabs/CDP/FileChooser/Fetch/Storage（ego lite）
```

### 3.3 原生能力利用策略（摘要）

| 能力域 | 现状 | 优化方向 |
|---|---|---|
| 选择器 | 自研 mark 为主 | **原生优先**：`@ref`/`loc=role/css/href`/`text=`/Playwright 子集/shadow root，框架 mark 仅兜底 |
| 效果判定 | 自研 DOM 探针 | **回执优先**：`receipt.dialog/popups` + `page.info()` + 条件等待 + MutationObserver |
| 页面/标签 | managed pages + 手工 switchPage | `tabs()`/`adopt`/`userPage()` + active page 持久化 + 页面角色 |
| 会话 | 按名称重附着 | `listTaskSpaces`/`claimTaskSpace`/`takeOverTaskSpace` + 状态机 |
| API 数据 | 无 | `page.fetch`（认证 fetch）承载 fixtures/cleanup/证据/身份校验 |
| 快照 | viewport 全量 | interactive / full_page / subtree(root) 按需 |
| 文件 | setInputFiles + fileChooser | fileChooser 优先 + `result.dialog` + 上传后核验 |
| 证据 | 失败时采集 | 会话级时间线 + 业务响应关联 + bundle 取证 |

### 3.4 契约增量（只增不改）

| 类别 | 增量 |
|---|---|
| Target | `ref`、`nth`、`nameContains`、`hasText`、`frame` |
| 动作（80→85） | `tabs`、`adopt`、`release`、`fetch`、`info` |
| 断言（30→34） | `tableCell`、`rowByKey`、`tabActive`、`businessErrorEvidence` |
| 快照 | `scope: full_page\|only_within_viewport\|subtree` + `root` |
| 结果字段 | `receipt`、`effectiveLocator`、`blocked`、`blockedBy`、`systemDefectId`、`evidence.timeline` |
| 会话 API | `resume`、`takeover`、`keepPages`、`activePage` |
| Promote | 脱敏、前缀固化、plan 元数据（appVersion/effectiveLocators/defectIds） |

---

## 4. 详细优化方案

### P0：原生优先内核（先解决"跑得稳、定位准、上下文不断"）

#### P0-1 原生优先定位链

- **方案**
  1. Target 增加 `ref`、`nth`、`nameContains`、`hasText`、`frame`。
  2. 解析顺序：`ref` → ego 原生选择器（`loc=role/css/href`、`text=`、`xpath=`、`>> nth`、`name*=`）→ 框架 mark 兜底（扩展 shadowRoot）→ 收紧歧义。
  3. 记录 `effectiveLocator`（实际生效选择器）到步骤结果。
- **改动点**：`src/core/step-ir.mjs`、`src/ego/runtime/locator.mjs`、`src/ego/runtime/executor.mjs`、`skills/nl-ego-test/references/step-ir.md`（重新生成）。
- **ego 承载**：snapshot ref、原生选择器引擎、shadow root 搜索、可交互祖先/兼容控件解析。
- **验收**：资信开户重跑 `evaluate` 占比 ≤10%；`role=button name=新增`、vxe 右键「附件」、`资信开户申请` 歧义均由原生路径解决。

#### P0-2 回执驱动的效果探针与等待策略

- **方案**：捕获原生动作返回值 `receipt`；效果判定顺序：`receipt.dialog/popups` → URL → `waitForSelector/Function` → MutationObserver → `page.events`（dialog/network/新页）→ popper/aria。仅全部无信号才判 `ACTION_NO_EFFECT`。
- **改动点**：`src/ego/runtime/executor.mjs`（interact/check/fill 等）、`src/ego/runtime/event-pump.mjs`。
- **ego 承载**：动作回执、`page.info()`、`waitForSelector/Function`、`page.events`。
- **验收**：新增按钮类点击 0 次假阴性；重跑固定等待占比 ≤20%。

#### P0-3 Tabs / adopt / active page

- **方案**：批次开始 `task.tabs()` 选 active；未管理且属于任务 → `adopt`；`switchPage` 支持 label/URL/active；会话持久化 `activePage` 与页面角色（shell/child/bpm）；用 `openedBy` 决定可关闭性。
- **改动点**：`src/ego/runtime/executor.mjs`、`src/server/sessions.mjs`。
- **ego 承载**：`tabs()`、`adopt`、`userPage()`、`openedBy`。
- **验收**：资信开户重跑 0 次手工 `switchPage`；BPM 新开标签可自动接管。

#### P0-4 会话续跑与 handoff 状态机

- **方案**：服务启动 `listTaskSpaces()` 按名称匹配；`agent` → `taskSpace(id)` 续跑；`agentDelegatedToUser` → 用户确认后 `takeOverTaskSpace(id)` + `userPage()/adopt`；`finish({keep})` 暴露 keepPages；状态机 `created→running⇄waiting_human→finished/error`。
- **改动点**：`src/server/sessions.mjs`、`src/server/http.mjs`（`resume`/`takeover` 端点）、`src/ego/execute.mjs`（keep 透传）。
- **ego 承载**：TaskSpace 所有权 API、`handOff`/`waitForControl`/`takeOverTaskSpace`。
- **验收**：服务重启后原会话继续执行；handoff 后能回到同一 space 并继续（用 BPM 验证码场景做集成测试）。

### P1：数据/证据/安全（让真实企业系统可安全、可复现地跑）

#### P1-1 `page.fetch` 认证通道

- **方案**：新增 `fetch` 动作（url/method/headers/body/timeoutMs/saveAs/expectStatus）；用于测试数据 find-or-create/清理、业务证据、身份/会话校验、版本探测；响应体脱敏入产物。
- **改动点**：`src/core/actions.mjs`、`src/ego/runtime/executor.mjs`、`src/core/dataset.mjs`（数据钩子）。
- **ego 承载**：`page.fetch()`（同源 cookie/CORS/service worker）。
- **验收**：数据准备/清理可脚本化；送审失败自动附最近接口响应。

#### P1-2 附件/下载统一适配

- **方案**：上传先 arm `waitForFileChooser` 再触发；`chooser.setFiles` + `result.dialog`；稳定 input 才用 `setInputFiles`；上传后核验行/状态/数量；附件矩阵（必需分类 vs UI 入口），缺入口 → `systemDefect`；下载 `saveAs` 生命周期记录。
- **改动点**：`src/ego/runtime/executor.mjs`、`src/core/assertions.mjs`（附件状态断言）。
- **ego 承载**：FileChooser、下载事件、evaluate 核验。
- **验收**：重渲染 input 上传成功率 100%；缺分类能被自动定性为系统缺陷。

#### P1-3 凭据引用与脱敏

- **方案**：`{{secret:NAME}}` 从本机密钥库/env 注入；执行期替换；StepIR/session.json/report/promote 计划全部脱敏；接管截图敏感信息脱敏或排除。
- **改动点**：`src/ego/execute.mjs`（输入注入）、`src/server/sessions.mjs`（落盘前脱敏）、`src/core/report.mjs`、`src/server/http.mjs`（promote）。
- **ego 承载**：参数走文件（ego env 不转发），不涉及 ego 内部。
- **验收**：产物中凭据明文 0 处。

#### P1-4 会话级证据时间线

- **方案**：console/network/dialog/popup 时间线跨批次持久化合并；`EGO_PAGE_UNRESPONSIVE` / `EGO_PAGE_EVALUATION_TIMED_OUT` 独立错误类别；`executionStopped`/`mayHaveLateEffects` 透出。
- **改动点**：`src/ego/runtime/executor.mjs`、`src/ego/runtime/event-pump.mjs`、`src/server/sessions.mjs`、`src/core/report.mjs`。
- **ego 承载**：`page.events`、CDP Runtime/Network。
- **验收**：报告可看整段流程的 console/network 时间线；挂起类错误可区分。

### P2：断言与用例闭环（让报告能直接交付）

#### P2-1 表格 DSL

- **方案**：按表头名定位列、按多列键定位行、单元格值、行数/小计；vxe 固定列按 `rowid` 去重。
- **改动点**：`src/core/assertions.mjs`、`src/ego/runtime/assertions.mjs`。
- **ego 承载**：evaluate/snapshot。
- **验收**：预期 1/2 用断言表达，无需 `predicate` 手写 DOM。

#### P2-2 预期结果闭环

- **方案**：`预期结果` → 断言引用；报告输出"已验证/未验证/被阻塞"覆盖率。
- **改动点**：`src/core/plan.mjs`、`src/server/sessions.mjs`、`src/core/report.mjs`。
- **验收**：2 条预期 100% 可追溯。

#### P2-3 blocked / 缺陷台账

- **方案**：步骤依赖/前置；上游失败 → `blocked` + `blockedBy`；`systemDefect` 聚合为缺陷清单（DEF-1/DEF-2…）；`knownDefect` 预期失败不污染通过率。
- **改动点**：`src/ego/runtime/executor.mjs`、`src/server/sessions.mjs`、`src/core/report.mjs`。
- **验收**：第 9–15 步显示 blocked 而非 failed；报告含缺陷清单。

#### P2-4 快照经济模式

- **方案**：`full_page/only_within_viewport/subtree(root)` 可选；readyTarget 不在视口自动 full_page；记录文档 epoch 与 ref 失效。（interactive 精简快照为后续项）
- **改动点**：`src/core/actions.mjs`、`src/ego/runtime/executor.mjs`、`src/server/sessions.mjs`。
- **验收**：同等信息量下快照体积/耗时下降 ≥50%。

### P3：固化与可运维性

- **P3-1 Promote 增强**：脱敏、通过前缀固化、plan 元数据（appVersion/effectiveLocators/defectIds）。
- **P3-2 环境/版本感知**：环境 profile（baseUrl、灰度参数）、应用版本采集、版本更新遮罩处理。
- **P3-3 缺陷证据自动化**：`FRONTEND_MODULE_ERROR` 自动 `page.fetch` 拉 bundle/chunk，检索缺失模块并附摘录。
- **P3-4 报告可读性**：按用例行号/阶段分组；阻塞/缺陷/预期覆盖率置顶；证据内嵌与脱敏。
- **验收**：阻断流程可固化通过前缀；报告可直接交付给业务/开发。

---

## 5. 实施计划

### 5.1 里程碑

| 阶段 | 内容 | 依赖 | 相对规模 |
|---|---|---|---|
| P0 | 原生优先定位、回执探针、tabs/active page、会话续跑 | 无 | L |
| P1 | `page.fetch`、附件适配、secret、会话时间线 | P0 | L |
| P2 | 表格 DSL、预期闭环、blocked/缺陷、快照经济 | P0/P1 | M |
| P3 | promote、环境/版本、bundle 取证、报告 | P2 | M |

### 5.2 回归与验证

1. **单测**：新增 target 解析、回执判定、tabs/adopt、resume、fetch、上传适配、表格 DSL、blocked/期望聚合。
2. **通用回归**：扩展 `scripts/generic-regression.mjs`（夹具站点）覆盖新动作/断言。
3. **真实用例回归**：资信开户重跑，预期结果仍是"系统缺陷阻塞"，但框架应正确产出：DEF-1/DEF-2 缺陷台账、第 9–15 步 blocked、预期覆盖率、无 evaluate 兜底、无假阴性。
4. **故障注入**：微应用模块缺失、版本更新遮罩、隐藏 file input、未管理标签、服务重启、人工接管验证码。
5. **安全验证**：产物明文扫描（凭据/手机号/身份证/附件路径）。

---

## 6. 验收指标

| # | 指标 | 基线 | 目标 | 测量方式 |
|---|---|---|---|---|
| 1 | `evaluate` 兜底占比 | 36.7% | ≤10% | steps.jsonl 统计 |
| 2 | `ACTION_NO_EFFECT` 假阴性 | ≥1 | 0 | 真实用例重跑 |
| 3 | 手工 `switchPage` | 24 | 0 | steps.jsonl |
| 4 | 固定等待占比 | 50.9% | ≤20% | duration 统计 |
| 5 | 服务重启续跑 | 不支持 | 支持 | 故障注入 |
| 6 | handoff 闭环 | 未验证 | 通过 | BPM 验证码场景 |
| 7 | 凭据明文 | 机制缺失 | 0 | 产物扫描 |
| 8 | 预期覆盖率 | 手工 | 100% | report.json |
| 9 | blocked 语义 | 无 | 全量 | report.json |
| 10 | 缺陷聚合 | 无 | 有 | report.html |
| 11 | 通过前缀固化 | 不支持 | 支持 | promote 产物 |

---

## 7. 风险与边界

| 风险 | 说明 | 应对 |
|---|---|---|
| httpOnly cookie 不可读 | ego 原生禁止 | 身份校验走页面/`page.fetch`；存储态仅部分恢复 |
| Space 不隔离 cookie | 本次复用已登录身份 | per-case profile/存储态策略；报告标注身份 |
| ref 失效 | 导航/重渲染/原始 CDP 后 | 快照 epoch + 自动重取 |
| `evaluate` 无 timeout 参数 | 长任务可能被安全超时 | bounded call；透出 `executionStopped/mayHaveLateEffects` |
| 截图 15s 问题 | 窗口不可见时 | 重试一次 + 降级 |
| `task.page(label)` 总是 truthy | 存在性误判 | 统一用 `pages()/tabs()` |
| `page.fetch` CORS | 跨域接口受限 | 同源接口优先；跨域走标准 Node fetch（无 cookie） |
| 真实系统写操作 | 送审/附件/数据 | 前置检查、数据台账、清理钩子、幂等 |
| 用户页保护 | `finish({keep:[]})` 不关闭用户页 | 以 `openedBy` 为准，`release` 交还 |

---

## 8. 附录

### A. 证据索引

- 干净会话报告：`runs/zixin-20261214/sess_mxmwz5aq_1/report.html` / `report.json` / `steps.jsonl` / `evidence/`
- 首轮全量会话：`runs/zixin-20261214/sess_mxmv6jd0_1/`
- 用例：`C:\工作\质量部\34_测试赋能组\web系统测试用例\业务中台\资信中心\资信开户\测试用例\资信开户.md`
- 附件数据：同目录 `数据集\测试附件.png`

### B. 相关文档

- [`EGO-NATIVE-CAPABILITY-MATRIX.md`](./EGO-NATIVE-CAPABILITY-MATRIX.md)：ego 原生能力逐项矩阵与详细设计
- [`CAPABILITY-MODEL.md`](./CAPABILITY-MODEL.md)：框架 80 动作 / 30 断言能力模型
- [`EGOLITE-FIRST-TEST-FRAMEWORK.md`](./EGOLITE-FIRST-TEST-FRAMEWORK.md)：框架总体方案
- [`S1-VERIFICATION.md`](./S1-VERIFICATION.md)：S1 真实系统验证记录

### C. 约束复述

- 不修改 ego 安装目录、不 `ego-browser upgrade`（除非用户明确要求）；
- 验证码/2FA → `handoff`，不猜；
- 凭据不落盘、不入 StepIR 字面量、不入报告；
- 不整 profile 清空，只用 `Storage.clearDataForOrigin`；
- 失败/降级/系统缺陷必须如实报告（`error.category`、`soft-failed`、`systemDefect`）。
