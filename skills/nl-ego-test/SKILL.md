---
disable-model-invocation: true
name: nl-ego-test
description: 用自然语言用例驱动 ego lite 做首次 Web 自动化测试：通过本机框架 HTTP API 读取 NL 用例与业务语义 → 生成 StepIR → 建会话逐步执行 → 读快照/证据/报告 → 固化回归计划。Use when the user wants to run, explore, or repair NL-driven browser tests against a web system with ego lite.
version: 0.3.0
entrypoints: [claude, codex, deepseek]
requiresMcp: false
---

# nl-ego-test · NL 驱动 ego 首次测试

本 skill 是**外部 coding agent 的驱动程序**：模型由你所在 harness 提供，框架**不内置 LLM**。
你只通过**本机框架 HTTP API** 操作（默认 `http://127.0.0.1:8788`，`NL_EGO_API` 可改），
不直连浏览器、不改 ego 安装目录。所有请求用 `scripts/api.mjs`（零依赖客户端）。

## 0. 硬边界（先看，不可违反）

| 约束 | 说明 |
|---|---|
| **不魔改 ego** | 只用 ego 官方原生能力；禁止修改 ego 安装目录、禁止 `ego-browser upgrade`（除非用户明确要求） |
| **不猜验证码** | 遇到验证码/2FA/授权 → 用 `handoff` 步骤停下，交人处理 |
| **凭据不落盘** | 账号/密码只从用例 `【】` 参数、`{{变量}}` 或 `{{secret:NAME}}` 读取；禁止写进日志、报告、StepIR 字面量或仓库。`{{secret:NAME}}` 由框架从 `NL_EGO_SECRET_*` 环境变量/本机密钥文件注入，产物落盘前自动回填脱敏 |
| **不整 profile 清空** | 禁止 `Network.clearBrowserCookies` 等 profile 级清空；只允许 `Storage.clearDataForOrigin` |
| **不伪造成功** | 失败/降级/系统缺陷必须如实报告（`error.category`、`soft-failed`、`systemDefect`） |

## 1. 启动框架服务

```bash
node src/cli.mjs serve --port 8788 --root <用例工作区> [--runs <产物目录>]
```

工作区里按目录约定放置：`测试用例/*.md`、`业务语义/*.semantic.md`、`数据集/*`（支持公共级/域级/中心级/用例级层级）。

## 2. 工作流（方案 §7.2）

```
① 预检    GET  /api/health → GET /api/meta
② 读用例  GET  /api/cases → GET /api/cases/{id}（返回 NLCase + 语义展开计划）
③ 建会话  POST /api/sessions { casePath }
④ 逐行落地：
   a. GET  /api/sessions/{id}/snapshot        取页面事实（语义快照）
   b. 你生成 StepIR（动作 + 定位 + 值 + 断言），参考 references/step-ir.md
   c. POST /api/sessions/{id}/steps { steps } 执行 → 返回结果
   d. 失败 → 读 error.category / escalation / evidence → 修正 StepIR（≤3 次）
   e. human 步骤 → 提示用户接管 → 用户确认后继续
⑤ 收尾    POST /api/sessions/{id}/finish     生成 report.html + steps.jsonl + evidence/
⑥ 固化    POST /api/cases/{id}/promote { steps } 写成可重放计划（或 GET /api/sessions/{id}/plan 导出）
```

**上下文与会话能力（v0.3）**：
- **activePage 自动附着**：批次内 `newPage`/`adopt`/`switchPage` 会被记住，下一批自动 `switchPage`，无需每批手工切换。
- **多标签/用户页**：`tabs`（列出 active/openedBy）、`adopt`（接管未管理标签，label 可作 alias）、`release`（交还用户/未知来源标签；agent 创建的用 closePage）。接管恢复时优先 TaskSpace 的 `userPage()`。
- **服务重启续跑**：`POST /api/sessions/{id}/resume` 重新附着原 Space；人工 handoff 后用 `POST /api/sessions/{id}/takeover`（ego `takeOverTaskSpace`）收回控制权。
- **保留页面**：`POST /api/sessions/{id}/keep-pages { pages:["p2"] }`，或 `finish` 前设置。
- **预期追踪**：断言步骤可带 `expectation`（预期文本/索引），报告输出「已验证/未验证/阻塞」覆盖率。
- **阻塞语义**：步骤可声明 `dependsOn: ["s1"]`，上游失败则本步 `blocked`（不计失败），报告聚合。
- **系统缺陷台账**：`systemDefect` 错误在报告「系统缺陷」区聚合，并列出受影响步骤。
- **认证数据通道**：`fetch` 动作走页面内 `page.fetch`（同源 cookie/CORS），用于测试数据准备/清理、业务证据、身份校验。

用 `scripts/api.mjs` 调：

```bash
node skills/nl-ego-test/scripts/api.mjs health
node skills/nl-ego-test/scripts/api.mjs cases
node skills/nl-ego-test/scripts/api.mjs case case_xxx
node skills/nl-ego-test/scripts/api.mjs session-create '{"casePath":"业务中台/.../资信开户.md"}'
node skills/nl-ego-test/scripts/api.mjs session-snapshot sess_xxx
node skills/nl-ego-test/scripts/api.mjs session-steps sess_xxx steps.json
node skills/nl-ego-test/scripts/api.mjs session-resume sess_xxx
node skills/nl-ego-test/scripts/api.mjs session-takeover sess_xxx
node skills/nl-ego-test/scripts/api.mjs session-keep-pages sess_xxx '["p2"]'
node skills/nl-ego-test/scripts/api.mjs session-finish sess_xxx
node skills/nl-ego-test/scripts/api.mjs promote case_xxx steps.json
```

## 3. 结果判读

每个步骤返回：
- `status`：passed / failed / soft-failed / retrying / blocked
- `error.category`：15 类之一（见 `references/error-categories.md`）
- `escalation`：交互升级记录（R0→R3）
- `evidence`：失败现场（snapshot / interactive / console / network / screenshot / files）
- `degraded`：能力降级说明（如截图→快照）
- `systemDefect`：前端模块/构建错误（**系统缺陷，不是用例问题**）
- `receipt`：ego 原生动作回执（popups/dialog，用作效果判定第一信号）
- `blockedBy`：本步被哪个上游步骤阻塞（`dependsOn` 语义）
- `tabs` / `adopted` / `fetch`：多标签与认证 fetch 的结构化结果

**修复优先级**：
1. `LOCATOR_NOT_FOUND` → 回快照，换更稳的定位（role+name / label / testid）
2. `LOCATOR_AMBIGUOUS` → 收紧（`exact:true`、`nth`、`row` 的 `keyColumn`）
3. `ACTION_NO_EFFECT` → 加 `verify` 让框架升级交互，或换动作（`click`→`press Enter`）
4. `ASSERTION_MISMATCH` → 看 `expected`/`actual`，判断是产品变了还是用例写错
5. `BUSINESS_RULE` → 换数据，或确认这是预期业务规则
6. `FRONTEND_MODULE_ERROR` → 报给开发（系统缺陷），不要改用例硬凑
7. `TIMEOUT` → 区分「慢」（调 `timeoutMs`）与「不出现」（改等待条件）

## 4. 目录

```
skills/nl-ego-test/
├─ SKILL.md
├─ references/
│  ├─ nl-case-format.md       # 用例 Markdown 语法（含资信开户示例）
│  ├─ asset-hierarchy.md      # 数据集/语义的公共级与用例级、解析优先级、覆盖与影响面
│  ├─ semantics.md            # 业务语义编写与引用
│  ├─ step-ir.md              # 动作/断言/定位完整清单（由契约自动生成）
│  ├─ native-first.md         # 原生优先定位、ref/nth/hasText、tabs/adopt、fetch、快照
│  ├─ error-categories.md     # 17 类错误与修复建议
│  ├─ ego-pitfalls.md         # ego 协议坑与规避
│  ├─ human-handoff.md        # 人机接管规范
│  ├─ evidence.md             # 证据采集与解读
│  └─ troubleshooting.md      # 常见故障排查
├─ scripts/
│  └─ api.mjs                 # 框架 HTTP API 客户端（零依赖）
└─ templates/
   ├─ plan.md                 # 规划模板（用例 → 步骤清单）
   └─ generate.md             # 生成 StepIR 模板
```