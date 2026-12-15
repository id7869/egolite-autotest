# ego 原生能力优化总结（2026-12-15）

> 分支：`feat/ego-native-optimization`（已合并到 `main`）
> 评审：Orca Pi 四轮 + Codex 多轮（单元 / HTTP 集成 / 真实 ego E2E）
> 最终结论：**PASS**（无 blocker/major；仅余非阻断 nit）

---

## 1. 目标与范围

以《资信开户》真实测试暴露的问题为输入，围绕「充分使用 ego lite 官方原生能力」做框架优化：

- 定位：原生选择器优先，减少企业组件（Element Plus / vxe-table）下的 `evaluate` 兜底。
- 效果判定：用 ego 动作回执与条件等待替代固定等待与脆弱 DOM 探针。
- 会话：页面/标签上下文、服务重启续跑、人工接管恢复。
- 安全：凭据引用与全产物脱敏。
- 用例语义：表格 DSL、预期覆盖率、blocked 依赖、系统缺陷台账。
- 数据/证据：`page.fetch`、会话级 console/network 时间线。

约束不变：**不修改 ego 安装目录、不引入私有补丁**；只使用官方 TaskSpace/Page/CDP 能力。

---

## 2. 交付结果

| 项 | 值 |
|---|---|
| 提交 | 8 个功能/修复提交 + 1 个合并提交 |
| 变更规模 | 约 33 文件，+3600 / −300（相对 main） |
| 动作 / 断言 | **85 / 34**（原 80 / 30） |
| 定位能力 | `ref`、`nth`、`nameContains`、`hasText`、`frame`、open shadow root |
| 测试 | 单测 **166**；原生能力回归 **36 项**（真实 ego）；通用回归 **103 步**；进阶套件 2/2 |
| 门禁 | `node --test` 166/166；`ci-check` 5/5；`ci-check --with-ego` exit 0 |

---

## 3. 核心优化

### 3.1 原生优先定位

- Target 新增 `ref`（ego snapshot ref，动作专用）、`nth`、`nameContains`、`hasText`、`frame`。
- 解析顺序：ref → ego 原生 `loc=role/css/href`、`text=`、`xpath=` → 框架 mark 兜底。
- mark 层支持 open shadow root、文本忽略大小写、`nth` 消歧；`label` 的 `for` 关联支持 ShadowRoot。
- 断言/表格/校验路径统一使用跨文档（iframe + shadow root）查找（`FIND_SOURCE` / `COUNT_SOURCE`）。
- 无法布设 DOM 探针的定位（如 `ref`）只允许 R0 一次，避免重复业务动作。

### 3.2 效果判定与等待

- 原生动作回执（`receipt.popups` / `receipt.dialog`）作为第一优先级效果证据。
- 语义定位点击先把 role/xpath/href 转为标记 CSS 再布探针，避免 R0 生效后重复 R1。
- DOM 探针忽略浏览器扩展注入（`crx-*`、`extension`、`immersive-translate`、`translate-popup`，含自定义标签与 html `data-*`），同时保留文本/属性变更判定。
- R3 键盘兜底使用原始 `step.target` 布探针；`ACTION_NO_EFFECT` 文案提示 `allowNoEffect:true`。

### 3.3 页面、标签与会话

- 新增动作：`tabs`、`adopt`、`release`、`info`；`switchPage` 支持 label / active / url。
- `snapshot` 支持 `scope: full_page | only_within_viewport | subtree` + `root`。
- 会话 `activePage` 自动附着；自动切换失败降级为 soft，继续在当前页执行，并保留 `autoSwitchHistory`。
- 新增 `resume` / `takeover` / `keep-pages`：按 ego ownership 选择 `taskSpace` / `takeOverTaskSpace` / `claimTaskSpace`；Space 不存在显式失败、不新建；`finish({keep})` 后可 claim 续跑。
- `cancel` 与 `finish` 竞争时取消为终态；成功批次清除历史 error，被恢复的错误进入 `errorHistory`。

### 3.4 数据、安全与证据

- 新增 `fetch` 动作（页面内 `page.fetch`，同源 cookie/CORS），用于数据准备/清理、业务证据、身份校验。
- `{{secret:NAME}}` 从环境变量/密钥文件/会话内存注入；证据目录、`session.json`、`steps.jsonl`、`report.json/html`、`--keep` runDir、stderr/error 全链路脱敏；JSON/JSONL 结构化脱敏。
- 会话级 console/network/dialog 时间线；业务断言失败附带最近接口响应。

### 3.5 断言与用例语义

- 新增断言：`tableCell`（表头列 + 多列行键，vxe 固定列去重）、`rowByKey`、`tabActive`、`businessErrorEvidence`。
- `dependsOn` → `blocked/blockedBy`，blocked 恒判未通过；跨批次依赖支持已提交/历史步骤。
- 断言步骤可带 `expectation`，报告输出已验证/失败/未验证/阻塞覆盖率。
- 报告聚合系统缺陷台账、autoSwitch/错误历史、预期覆盖率。

---

## 4. 行为变化与迁移注意

| 变化 | 说明 |
|---|---|
| `casePath` 必须存在 | 工作区内缺失返回 404；ad-hoc 会话需显式 `allowAdHoc:true`；工作区外默认 403（`allowExternalCasePath` 可放行） |
| `waitForDownload` | 点击触发下载必须写 `trigger`（框架先 arm 再点击）；旧「先 click 再 wait」无法捕获 |
| `snapshot.scope` | 合法值为 `full_page` / `only_within_viewport` / `subtree`；`viewport` 会被 422 拒绝 |
| `promote` | 支持 `sessionId` 复用会话内存 secrets；无 secrets 且含字面量值时返回 `warning`；计划保留 `{{secret:NAME}}` |
| blocked / soft | blocked 恒判未通过；`soft-failed` 默认判失败，`strictSoft:false` 才放宽 |
| 恢复/接管 | `resume` 对 finished-with-keep 走 claim；未启动/不存在 Space 返回 409，不再静默新建 |
| 错误分类 | 新增 `PAGE_UNRESPONSIVE`、`FETCH_STATUS_MISMATCH`、`BLOCKED`、`STEP_DEPENDENCY_UNKNOWN/INVALID`；`RELEASE_NOT_ALLOWED` 归 `BUSINESS_RULE` |

---

## 5. 验证与评审记录

### 5.1 自动化门禁

```
node --test "tests/*.test.mjs"          → 166 passed
node scripts/ci-check.mjs               → 5/5, exit 0
node scripts/ci-check.mjs --with-ego    → 通用 103（102 + 1 预期软失败）
                                          原生 36/36
                                          进阶套件 2/2
                                          exit 0
```

原生回归覆盖：表格 DSL/多表固定列、shadow root 断言与 check/fill、iframe 坐标（border/scale/padding、trusted R1）、扩展注入噪声、下载 trigger、tabs/popup/adopt/closePage、fetch/saveAs、业务证据、凭据脱敏（结果/证据/`--keep`）、blocked 批内/跨批、claim/finish(keep)/resume。

### 5.2 评审修复主线

- **Pi 四轮**：`--keep` 明文泄漏、blocked 假绿、claim/resume 失效页、iframe R1 坐标、autoSwitch 历史、软失败判定、错误历史等。
- **Codex 多轮**：语义点击重复（R0/R1 双触发）、iframe border+transform/padding、`waitForDownload`、扩展注入假阳性、promote 明文、casePath 边界、chunked Content-Type、R3 键盘兜底等。
- 最终 Codex 独立确认（全新页面、真实扩展注入、无 3.5s 等待）：fetch-only 点击 `ACTION_NO_EFFECT`，keydown-only 走 R3，文本/属性变更不过度拦截。

---

## 6. 剩余非阻断项

1. `native-regression` 的 iframe scale/pad 用例断言 trusted R1 坐标命中，但未断言 click 步骤自身状态（夹具目标为无副作用 div，步骤本就预期 failed）。
2. 截图像素级脱敏未实现（文本产物已全链路脱敏）；填过敏感值的失败截图仍可能可见明文。
3. 真实 BPM 验证码 handoff → `takeOverTaskSpace`/`userPage()` 的端到端仍依赖人工环境，未在本地构造。
4. P2/P3 计划项（快照 interactive 经济模式、promote 通过前缀固化、环境/版本感知、`FRONTEND_MODULE_ERROR` 自动 bundle 取证）尚未实现。

---

## 7. 后续建议

1. 在真实业务系统上用 `waitForDownload{trigger}`、`tableCell`、`expectation`、`dependsOn` 重写《资信开户》可重放计划，验证长期稳定性。
2. 为项目沉淀定位别名包（菜单搜索框、查询面板、附件树、vxe 行选择器），进一步降低 `evaluate` 兜底比例。
3. 在 CI 中启用 `--with-ego`（需 ego lite）作为发布门禁；本地保留 `ci-check` 快速门禁。
4. 继续补齐 P2/P3 项，并评估把 `run` 会话产物接入缺陷管理系统。

---

*相关文档：`docs/EGO-NATIVE-CAPABILITY-MATRIX.md`、`docs/EGOLITE-FIRST-TEST-OPTIMIZATION-PLAN.md`、`docs/CAPABILITY-MODEL.md`、`skills/nl-ego-test/references/native-first.md`。*
