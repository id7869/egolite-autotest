# NL 驱动首次测试框架 · 启动指南

> 目标：以 ego lite 为底座，NL 用例驱动、skill 驱动 Agent、支持公共/用例级数据集与业务语义、只用官方原生能力。
> 方案全文见 [EGOLITE-FIRST-TEST-FRAMEWORK.md](./EGOLITE-FIRST-TEST-FRAMEWORK.md)。

## 当前进度

| 里程碑 | 状态 | 验证方式 |
|---|---|---|
| S0-1 用例解析（真实 `资信开户.md`） | ✅ | `node src/cli.mjs plan <case.md>` → 15 步 + 2 预期 |
| S0-2 资产层级（公共级/用例级、同名覆盖） | ✅ | `node src/cli.mjs assets <case.md>`；单测覆盖 |
| S0-3 业务语义（参数化 + 展开） | ✅ | 单测全绿 |
| S0-4 通用执行器（85 动作 / 34 断言） | ✅ | `node scripts/generic-regression.mjs` → 103 步（102 通过 + 1 预期软失败） |
| S0-5 交互升级（DOM→鼠标→祖先→键盘） | ✅ | vxe radio 实测 R0 失败、R1 成功 |
| S0-6 失败取证与错误分类（15 类） | ✅ | 失败步骤自动带 snapshot/元素清单/console/network |
| S0-7 优雅降级 | ✅ | 截图不可用 → 快照 + `degraded` 标记 |
| S0-8 数据驱动 + 套件 + 钩子 + 重试 | ✅ | `node src/cli.mjs suite tests/fixtures/suite.json` → 3 测试 / 5 行 |
| S0-9 报告（控制台/JSON/HTML） | ✅ | `--html` / `--json` 产出报告 |
| S0-10 iframe 定位 | ✅ | `suite-advanced.json` 的「iframe 内定位与交互」 |
| S0-11 软断言 | ✅ | `"soft": true`，失败不中断，标 `soft-failed` |
| S0-12 并行执行 | ✅ | `--concurrency N`，并发单位是测试 |
| S0-13 视觉基线 | ✅ | `assert.kind = visual`，创建/比对/差异图 |
| S0-14 HTTP 服务（方案 §3.1/§7.2） | ✅ | `node src/cli.mjs serve`；端点与方案逐条对应 |
| S0-15 会话产物落盘 | ✅ | `runs/<id>/session.json + steps.jsonl + evidence/ + report.html` |
| S0-16 证据补全（trace + 失败截图） | ✅ | 6 类证据落盘；截图不可用时诚实降级 |
| S0-17 重试分级 | ✅ | transient 重试 / permanent 不重试 |
| S0-18 资产引用扫描 | ✅ | `assets refs` / `GET /api/assets/{name}/references` |
| S0-19 files 数据集 | ✅ | `{{附件:名}}` → upload |
| S0-20 用例集目录同步 | ✅ | `workspace scan/apply`（幂等） |
| S0-21 录制 / 视频 / CI | ✅ | `run --record` / `startScreencast` / `.github/workflows/ci.yml` |
| S1-1 真实系统前 4 步 | ✅ | `node scripts/s1-credit-open.mjs` |
| S1-2 真实系统 5–8 步 | 待做 | 见 `docs/S1-VERIFICATION.md` 的差异说明 |
| S1-3 skill 交付 | ✅ | `skills/nl-ego-test/` |

> **框架是通用的**：`generic-regression.mjs` 不依赖任何业务系统，覆盖定位/交互/断言/仿真/存储等能力面。
> 资信开户只是联调样本，用于验证真实业务场景（SSO、vxe 表格、跨系统、验证码）。

## 目录结构

```
egolite-autotest/
├─ docs/
│  ├─ EGOLITE-FIRST-TEST-FRAMEWORK.md   # 方案（v2）
│  ├─ CAPABILITY-MODEL.md               # 通用能力模型（动作/断言/定位/机制）
│  ├─ S1-VERIFICATION.md                # 真实系统验证记录
│  └─ GETTING-STARTED.md                # 本文件
├─ src/
│  ├─ cli.mjs                           # parse/assets/plan/validate/run/suite/capabilities
│  ├─ core/                             # 框架契约（与前端无关）
│  │  ├─ actions.mjs                    # 80 个动作定义
│  │  ├─ assertions.mjs                 # 30 个断言定义 + 比较器
│  │  ├─ step-ir.mjs                    # StepIR 校验
│  │  ├─ dataset.mjs                    # CSV/JSON 数据集 + 变量替换
│  │  ├─ runner.mjs                     # 套件/钩子/重试/数据驱动编排
│  │  ├─ suite.mjs                      # 套件文件加载
│  │  └─ report.mjs                     # 控制台/JSON/HTML 报告
│  ├─ parser/
│  │  ├─ nl-case.mjs                    # 兼容资信开户格式的 NL 用例解析
│  │  └─ semantic.mjs                   # .semantic.md 解析 + 参数展开
│  ├─ assets/resolver.mjs               # L0–L3 层级解析
│  └─ ego/
│     ├─ session.mjs                    # 官方 CLI 调用协议
│     ├─ execute.mjs                    # StepIR → 执行 → 结果
│     └─ runtime/                       # 运行在 ego 内的执行器
│        ├─ executor.mjs                # 动作分发 + 交互升级 + 取证
│        ├─ locator.mjs                 # 12 定位族解析
│        ├─ assertions.mjs              # 34 断言实现
│        └─ eval.mjs                    # 表达式求值兼容层
├─ scripts/
│  ├─ generic-regression.mjs            # 通用能力回归（不依赖业务系统）
│  ├─ s1-credit-open.mjs                # 真实系统前 4 步
│  └─ smoke-e2e.mjs                     # 最小冒烟
└─ tests/
   ├─ core.test.mjs                     # 契约单测
   ├─ parser.test.mjs                   # 解析单测
   ├─ mechanism.test.mjs                # 数据集/套件/重试/报告单测
   └─ fixtures/
      ├─ generic-plan.json              # 103 步通用能力计划
      ├─ suite.json                     # 3 测试套件（含数据驱动）
      └─ site/                          # 本地验证站点 + data/customers.csv
```

## 快速验证

```bash
# 1) 框架能力矩阵（不启动浏览器）
node src/cli.mjs capabilities

# 1b) 启动框架 HTTP 服务（方案 §3.1）
node src/cli.mjs serve --port 8788 --root <用例工作区>
node skills/nl-ego-test/scripts/api.mjs health

# 2) 通用能力回归（自带本地站点，随机端口；无需 Python）
node scripts/generic-regression.mjs

# 3) 套件回归（3 测试 / 5 行，含数据驱动；产出报告）
node src/cli.mjs suite tests/fixtures/suite.json --html report.html --json report.json

# 3b) 进阶能力（iframe / 软断言）+ 并行
node src/cli.mjs suite tests/fixtures/suite-advanced.json --concurrency 2

# 4) 单测（166 项）
node --test "tests/*.test.mjs"

# 4b) CI 门禁（本地，与 GitHub Actions 完全一致）
node scripts/ci-check.mjs            # 不含 ego
node scripts/ci-check.mjs --with-ego # 含真机回归

# 5) 解析真实用例
node src/cli.mjs plan "examples/资信开户/测试用例/资信开户.md"

# 6) 真实系统前 4 步（需要能访问被测系统）
node scripts/s1-credit-open.mjs
```

## 核心机制速查

### 用例写法（兼容现有 Markdown）

```markdown
# 测试用例模板
- 用例名称：资信开户
- 被测地址：https://...
## 操作步骤
1. {{登录中台}} 企业id=10000001 账号=10000002 密码={{密码}}
2. 在客户名称字段，填入【示例客户有限公司】回车
## 预期结果
- 审批状态=审批通过
```

### 资产层级（目录即层级）

```
<用例集根>/业务语义/           L0 公共级
<域>/业务语义/                 L1
<中心>/业务语义/               L2
<用例目录>/业务语义/           L3 用例级（同名覆盖上层）
```

显式跨层：`{{语义@公共:登录中台}}`、`{{数据集@中心:客户清单.csv}}`

### StepIR（Agent 生成、框架执行）

```js
{ id:'s1', action:'click',
  target:{ by:'role', role:'button', name:'查询' },   // 或 testid/label/placeholder/text/css/xpath/href/alt/title/row
  verify:{ kind:'selector', target:{ by:'css', selector:'#result' } },  // 可选：效果校验，失败则自动升级交互
  assert:{ kind:'text', expected:'审批通过' } }
```

**动作**：80 个，见 `docs/CAPABILITY-MODEL.md` §2
**断言**：30 个，见 §3
**定位族**：12 个，见 §4

**交互升级**（框架自动，无需配置）：

```
R0 DOM 动作 → R1 真实鼠标事件 → R2 可交互祖先 → R3 键盘
```

当 `verify` 未通过时逐级升级，结果里记录 `escalation`。

**错误分类**：15 类，失败结果含 `error.category`，便于诊断。
**失败取证**：自动带 `snapshot` + `interactive`（可交互元素清单）+ `console` + `network`。
**优雅降级**：环境能力不可用时降级并标 `degraded`（如 ego 窗口未显示时截图 → 快照）。

### 三个必须规避的 ego 协议坑

| 坑 | 规避 |
|---|---|
| stdin 默认按 CJS 解析（顶层 await 报错） | 入口用 `async IIFE`（`buildEntryScript` 已内置） |
| 所有输出走 stderr，stdout 为空 | 结果写 `result.json` |
| shell env 不转发 | 输入写 `input.json` |

## 下一步（S1）

1. 用 `资信开户.md` 前 6 步做真实系统验证（登录 → 菜单 → 新增 → 选客户 → 填额度 → 细单编辑）
2. 补 `upload` 与多标签页（中台 + BPM）
3. 补 `human` 步骤（验证码接管）
4. 补证据包（snapshot/screenshot/console/network/trace）
5. 写 skill（`skills/nl-ego-test/`）

## skill 交付（S1-3）

```bash
node skills/nl-ego-test/scripts/verify.mjs   # 只读自检
```

放置方式：把 `skills/nl-ego-test/` 复制到 harness 的 skills 目录（框架不安装、不写入 harness）：

| entry | 路径 |
|---|---|
| `claude` | `~/.claude/skills/nl-ego-test/` 或 `<repo>/.claude/skills/nl-ego-test/` |
| `codex` | `~/.codex/skills/nl-ego-test/` 或 `~/.agents/skills/nl-ego-test/` |
| `deepseek` | `~/.dsh/skills/nl-ego-test/` 或 `<repo>/.agents/skills/nl-ego-test/` |

skill 结构：

```
skills/nl-ego-test/
├─ SKILL.md                       # 工作流 + 硬边界
├─ references/
│  ├─ step-ir.md                  # 动作/断言/定位（由脚本从契约生成）
│  ├─ error-categories.md         # 15 类错误与修复
│  ├─ ego-pitfalls.md             # 11 个协议坑
│  ├─ human-handoff.md            # 人机接管规范
│  └─ evidence.md                 # 证据解读
└─ scripts/verify.mjs             # 只读自检
```

契约变更后重新生成参考文档：

```bash
node scripts/gen-skill-reference.mjs
```
