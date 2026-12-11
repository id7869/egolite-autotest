# ego-lite 首次 Web 自动化测试框架方案（v2 · NL 驱动）

> 调研对象：`citrolabs/ego-lite`（本机 ego lite **0.6.4.33**，Chromium 158.0.8127.89，内嵌 Node v26.13.0）
> 参考：`C:\dsh-workspace\branch1\pw-auto-framework`（**只借鉴机制，不合并、不改动**）
> 真实数据集：`examples/资信开户`
> 结论日期：2026-12-10 · v2 按用户方向修正

---

## 0. 方向修正与结论

**v1 曾设想「双引擎、把 ego 首次测试并入 pw-auto 回归」——已废弃。** 按本轮明确要求：

| 约束 | 落实 |
|---|---|
| 不合并 pw-auto | pw-auto **保持不动**；ego-lite 自成独立框架，仅**借鉴**其 skill 驱动 / NL 生成任务 / 业务语义 / 本地用例集目录机制 |
| NL 为主驱动 | 用例以**自然语言一行一句**书写（沿用资信开户现有 Markdown 格式），Agent 负责 NL→ego 脚本执行 |
| skill 驱动 agent | 交付一份静态 skill（参考 `pw-auto-test/SKILL.md`），外部 coding agent 读取后调用框架 API |
| 数据集 | 支持 `资信开户/数据集/` 这类「附件 + 参数」目录；`{{变量}}` 语法沿用 |
| 业务语义 | 支持上层可复用的语义单元（`资信开户/业务语义/` 目录，多用例共用） |
| 官方原生、不魔改 | 只用 `ego-browser` CLI + `globalThis.ego` 原生绑定 + `page.cdp()`；**不 fork、不 patch、不改浏览器** |

**一句话结论**：ego lite 缺的是**测试语义层**（断言/用例/结果/证据/登录态导出），而这些都能在**不碰 ego 的前提下**用一个薄框架补齐——因为 ego 的 `page.cdp()` 已开放 CDP，`--sdk-path` 与 `import` 已开放运行时扩展，`handOff/takeOver` 已开放人机协作。

---

## 1. 为什么 ego lite 适合「首次测试」

| 首次测试的核心需求 | ego 原生能力 | 实测证据 |
|---|---|---|
| 真实浏览器身份（SSO/企业账号） | 可导入 Chrome/Edge 真实 profile | `ego-browser import list` 列出本机 Chrome/Edge |
| 人机协作（验证码/2FA/授权） | `handOff` / `takeOver` / `waitForControl` | handOff 后动作返回 `EGO_TASK_SPACE_USER_IN_CONTROL`，takeOver 后恢复 |
| 跨系统流程（中台 + BPM） | 单 Space 多标签页 | 实测同时打开中台 SSO 与 BPM 登录页，各自快照正常 |
| 语义理解页面 | 高质量 a11y 快照 | 中台/ BPM 真实页面快照含 role/name/ref |
| 视觉兜底（图片验证码） | 元素级截图 | 验证码区域截图 110×34，内容清晰可读（实测识别出 `4a29`） |
| 表格行内操作 | `evaluate` + `loc=css` | 「缺省账户」行编辑、非缺省行删除均验证通过 |
| 附件上传 | `setInputFiles` / `waitForFileChooser` | 直接赋值与弹窗选择两条路径均成功 |
| 右键菜单 | `click(..., {button:'right'})` | 实测触发 contextmenu |
| 快速迭代 | 快照 ref 同文档内直接可用 | `@2` 点击成功；跨文档失效（需重快照） |

---

## 2. ego lite 的缺口（必须由框架补齐，且都能在原生 API 上补齐）

| 缺口 | 现状（实测） | 补齐方式（不魔改） |
|---|---|---|
| **断言** | 无 `expect` | 框架层实现 `assert`：`waitForFunction` 轮询 + `evaluate` 取值 + 失败信息含 expected/actual/定位器 |
| **用例/步骤模型** | 无 `test()` | 框架定义 NL 用例 + 执行计划；每行 NL 编译成一个可执行单元 |
| **结构化结果** | 只有退出码 | 结果写 JSON 文件（`session.json`），含每步 status/duration/error/evidence |
| **证据** | 仅截图 | 封装 snapshot / console / network（`page.events()`）/ trace（`Tracing.start/end` + `IO.read`） |
| **登录态导出** | `Network.getCookies` 被禁（`Reading cookies is not allowed`） | 用 `document.cookie`（非 httpOnly）+ `DOMStorage.getDOMStorageItems`（localStorage）自建 state；**httpOnly 需人机接管或另行导入** |
| **测试隔离** | Space **不隔离 cookie**（同 profile 共享） | 每次会话用独立 profile（`createProfile`，原生绑定存在）；或会话结束按 origin 清理（`Storage.clearDataForOrigin`） |
| **定位族** | `loc=` 仅 role/css/href | 框架提供「定位解析器」：testId/label/placeholder/text → 先 `evaluate` 找元素打标记 → `loc=css:[data-nltest]` |
| **等待/重试** | 动作默认 3s | 框架按步骤配置 timeout；`waitForSelector/URL/Function` 优先 |
| **脚本协议坑** | CJS 默认、输出走 stderr、env 不转发 | 固定入口（`import` 或 `async IIFE`）+ 输入 JSON 文件 + 结果文件 |

> **关键**：以上全部通过 **官方 CLI + 原生绑定 + CDP** 实现，**不需要改 ego 源码、不需要 fork 浏览器**。这正是「保持官方原生能力」的含义。

---

## 3. 总体架构（ego-lite 独立框架）

```
┌────────────────────────────────────────────────────────────────────┐
│  上层：用例资产（文件即源，分层：公共级 L0 → 域级 L1 → 中心级 L2     │
│  → 用例级 L3；最近优先，同名下层覆盖上层）                            │
│  测试用例/*.md   ·  业务语义/*.semantic.md  ·  数据集/*            │
└───────────────────────────┬────────────────────────────────────────┘
                            │ 解析 / 校验 / 展开语义 / 注入变量
┌───────────────────────────▼────────────────────────────────────────┐
│  框架服务 nl-ego（Node，独立进程，仅本机）【已实现：src/server/】      │
│  · 用例仓库：解析 Markdown → NLCase（行号、变量、语义引用）           │
│  · 语义仓库：展开 semantic → 行序列（参数化）                        │
│  · 执行编排：生成 ego 脚本 → spawn ego-browser → 收集结果             │
│  · 断言库 / 定位解析 / 证据采集 / 登录态                              │
│  · 报告：session.json + evidence/ + HTML                             │
│  · HTTP API（供 skill / UI 调用）【已实现：§7.2 全部端点】             │
└───────────────────────────┬────────────────────────────────────────┘
                            │ spawn(ego-browser.exe nodejs)
┌───────────────────────────▼────────────────────────────────────────┐
│  ego lite（官方原生，不改）                                          │
│  TaskSpace · Page · snapshot · 交互 · CDP · handOff/takeOver         │
└────────────────────────────────────────────────────────────────────┘
```

### 3.1 分层与边界

| 层 | 职责 | 不做什么 |
|---|---|---|
| **资产层** | Markdown 用例、语义、数据集（人类可编辑） | 不执行 |
| **框架服务** | 解析、语义展开、变量注入、脚本生成、执行、断言、证据、报告 | 不改 ego、不内置模型 |
| **skill** | 告诉外部 agent「怎么读资产、怎么调 API、怎么处理人机接管」 | 不执行浏览器 |
| **ego** | 浏览器 + 页面操作 + 快照 + CDP | 不判定 pass/fail |

### 3.2 模型边界（沿用 pw-auto 的纪律）

- **框架不内置 LLM**：NL→执行由**外部 agent** 完成；框架只做结构校验、执行、断言、证据。
- **skill 是静态文件**：用户自行放入 harness skills 目录，框架不安装、不写 harness。
- **文件即源**：用例/语义/数据集以目录里的 Markdown/附件为准，框架只读不写（除运行产物）。

---

## 4. NL 用例模型（沿用资信开户现有格式）

### 4.0 资产层级：数据集与业务语义「公共级 / 用例级」双形态

数据集与业务语义**既可公共复用，也可用例私有**。采用「**目录即层级**」——离用例越近优先级越高，最近的同名声明覆盖上层：

```
<用例集根>                          # L0 公共级（全用例集共用）
├─ 业务语义/                        #   例：登录中台、打开菜单
├─ 数据集/                          #   例：公共客户清单、通用附件
└─ 业务中台/                        # L1 域级
   ├─ 业务语义/
   ├─ 数据集/
   └─ 资信中心/                     # L2 中心级
      ├─ 业务语义/
      ├─ 数据集/
      └─ 资信开户/                  # L3 用例级（用例所在目录）
         ├─ 业务语义/
         ├─ 数据集/测试附件.png     #   ← 现有资产即用例级
         └─ 测试用例/资信开户.md
```

| 层级 | 位置 | 典型内容 |
|---|---|---|
| **公共级 L0** | 用例集根下 `业务语义/` `数据集/` | 全公司/全业务中台通用：SSO 登录、菜单导航、通用附件 |
| **域级 L1** | `业务中台/业务语义/` | 域内共用：中台统一登录、权限模型 |
| **中心级 L2** | `资信中心/业务语义/` | 中心内共用：客户选择弹窗、资信账户表格操作 |
| **用例级 L3** | `资信开户/业务语义/` `数据集/` | 仅本用例使用（现有 `测试附件.png` 属于此级） |

**解析规则（最近优先）**：

1. 引用 `{{登录中台}}` / `{{附件:测试附件.png}}` 时，从**用例所在目录向上逐级查找**，命中即用（L3 → L2 → L1 → L0）。
2. **同名覆盖**：下层与上层同名时，下层生效，并在解析结果里记录 `resolvedFrom`（实际命中层级）与 `shadowed`（被覆盖的上层声明），供审计。
3. **同层重名**：同一层级出现两个同名语义/同名数据集 → **解析错误**（`ASSET_AMBIGUOUS`），不猜。
4. **显式指定层级**（需要引用非最近的同名资产时）：`{{语义@公共:登录中台}}`、`{{语义@中心:选择客户}}`、`{{数据集@公共:客户清单.csv}}`；层级别名 `公共/域/中心/用例`。
5. **未命中** → `ASSET_NOT_FOUND`，解析期报错（不推迟到运行期）。

**影响面（公共级的代价）**：修改一个公共语义/数据集会影响所有引用它的用例。框架提供**引用扫描**（`GET /api/assets/{name}/references`）：列出直接/间接引用该资产的用例与语义，作为变更前的门禁依据。这与 pw-auto `SEMANTICS.md` 的「影响面门禁」同口径，但独立实现。

**边界**：语义只能引用**同层或更高层**的语义（L3 可引 L2/L1/L0；L0 不可引 L3），防止公共资产反向依赖用例私有资产。数据集不参与语义嵌套（只由用例调用点引用）。

### 4.1 真实数据集的形态（已核对）

```
资信开户/
├─ 测试用例/资信开户.md      # 15 步 NL + 预期结果（跨中台+BPM 两系统）
├─ 业务语义/                 # 空目录（预留，正是本方案要填的）
└─ 数据集/测试附件.png       # 上传附件（1152×720 空白图）
```

现有 Markdown 结构：

```markdown
# 测试用例模板
- 用例名称：资信开户
- 被测地址：https://app.example.com/wel/index
- 关联数据文件：
- 前置条件：

## 操作步骤
1. 打开中台系统…使用企业id【10000001】，账号【10000002】，密码【…】完成登录
2. 在左上角菜单名称输入"资信开户申请"…
…
15. 点查询按钮…

## 预期结果
- 在"资信开户申请"界面，客户【示例客户有限公司】…审批状态=审批通过
- 在"当前资信综合查询"界面…账户正式额度=20000…
```

**这已经是 NL 用例**，无需改写格式。框架只需**增强解析**（见 4.2），并**新增 front-matter**（可选，兼容旧文件）。

### 4.2 用例解析规则（兼容现有格式 + 可选增强）

| 语法 | 语义 | 示例 |
|---|---|---|
| `## 操作步骤` 下 `N. 文本` | 第 N 步（行号=步号） | `3. 点击左上方新增按钮` |
| `## 预期结果` 下 `- 文本` | 断言（不占操作步号） | `- …审批状态=审批通过` |
| `【…】` | 参数（字面值） | `客户【示例客户有限公司】` |
| `{{列名}}` | 数据集变量 | `密码{{密码}}` |
| `{{语义名}}` 或 front-matter `semantics:` | 引用业务语义 | `{{登录中台}}` |
| 可选 front-matter | 元数据 | `systemId/baseUrl/dataset/tags/enabled` |

**兼容性**：无 front-matter 的旧文件按「单用例、无数据集、无语义」解析；有 front-matter 时按其字段增强。**不强制迁移**。

### 4.3 业务语义（公共级 / 用例级均可）

语义可放在任意层级（L0–L3），按 4.0 的「最近优先」解析。**公共语义**放 L0/L1，供多个用例共用；**用例私有语义**放 L3。

```markdown
<!-- 公共级：业务语义/登录中台.semantic.md -->
---
name: 登录中台
params:
  - name: 企业id
  - name: 账号
  - name: 密码
---
打开中台系统 https://app.example.com/wel/index 使用企业id【{{企业id}}】，账号【{{账号}}】，密码【{{密码}}】完成登录
```

```markdown
<!-- 用例级：资信开户/业务语义/选择客户.semantic.md -->
---
name: 选择客户
params:
  - name: 客户名称
---
点击客户编码旁边三个点，在弹框中输入客户名称【{{客户名称}}】回车，选择客户，再点确定
```

用例引用（两者写法一致，框架按层级自动解析）：

```markdown
## 操作步骤
1. {{登录中台}} 企业id=10000001 账号=10000002 密码={{密码}}
2. 在左上角菜单名称输入"资信开户申请"…
6. {{选择客户}} 客户名称=示例客户有限公司
```

**展开规则**：语义在**解析期**展开为行序列（不是运行期），因此：
- 语义内部只认形参 `{{param}}`，不认数据集列；
- 数据集列只能在调用点传入；
- 展开后可审计（保留 `origin: semantic@<层级>/<name>#L1`）；
- 语义参数可继续引用**更高层**语义（如 L2 语义内调用 L0 登录），但不可引用更低层（见 4.0 边界）。

> 与 pw-auto `docs/SEMANTICS.md` 的口径一致（编译期展开、参数契约、影响面扫描），但**独立实现**，不依赖其代码。

### 4.4 数据集（公共级 / 用例级均可）

资信开户的「数据集」目前是**附件**（上传文件），不是 CSV 表格。因此数据集模型需要支持两类，且两类都可放任意层级：

| 类型 | 用途 | 示例 |
|---|---|---|
| `files` | 上传附件（`setInputFiles`） | `测试附件.png`（用例级） |
| `table` | 参数表格（CSV/JSON，逐行执行） | `客户清单.csv`（公共级，多用例共用） |

引用写法与层级解析：

| 写法 | 含义 |
|---|---|
| `{{附件:测试附件.png}}` | 按 4.0 最近优先查找附件 |
| `{{数据集@公共:客户清单.csv}}` | 显式引用公共级数据集 |
| `{{列名}}` | 引用当前用例绑定数据集的列（`table` 类型） |
| front-matter `dataset: 客户清单.csv` | 绑定表格数据集（同样支持层级解析与 `@层级` 前缀） |
| front-matter `files: [测试附件.png]` | 声明本用例使用的附件清单（校验存在性） |

**解析规则与语义一致**：最近优先、同名下层覆盖、同层重名报 `ASSET_AMBIGUOUS`、未命中报 `ASSET_NOT_FOUND`。

**与 pw-auto 的差异（刻意）**：pw-auto 要求「每个 CSV 只能被一个用例引用」（数据集归属用例）；本框架允许**公共数据集被多用例引用**（只读共享），因为资信开户这类场景中客户清单/附件天然是跨用例资产。用例级数据集仍可独占。

---

## 5. 执行模型（NL → ego 脚本）

### 5.1 两段式：Agent 规划 + 框架执行

```
① 框架解析 NL → NLCase（行序列 + 变量 + 语义展开）
② 外部 Agent 逐行「落地」：读页面快照 → 生成 StepIR（动作 + 定位 + 值 + 断言）
③ 框架校验 StepIR → 生成 ego 脚本 → spawn ego-browser 执行
④ 框架采集结果/证据 → 写 session.json → 供下一轮
```

**为什么不让 Agent 直接写 ego 脚本**：ego 脚本含 ref/时序，不可审计、不可重放、无法做断言。StepIR 是稳定中间层（动作 + 多候选定位 + 断言），框架负责把它翻译成 ego 调用。

### 5.2 StepIR（框架自有，非 ego 概念）

```ts
type StepIR = {
  id: string;                    // s1, s2...
  nlLine: number;                // 对应 NL 行号（1 基）
  intent: string;                // 原 NL 文本
  action: 'goto'|'click'|'fill'|'press'|'select'|'check'|'hover'
        |'upload'|'rightclick'|'switchTab'|'wait'|'assert'|'human'|'evaluate';
  target?: TargetIR;             // 多候选，按稳定性排序
  value?: string;
  wait?: { until:'visible'|'hidden'|'url'|'networkIdle'|'function'; timeoutMs?:number; expr?:string };
  assert?: { kind:'text'|'visible'|'value'|'url'|'title'|'count'|'aria'|'row'; expected:string; target?:TargetIR };
  human?: { reason:'login'|'captcha'|'2fa'|'approval'; timeoutMs:number };
  tab?: string;                  // 目标标签页（跨系统）
  evidence?: { snapshot?:boolean; screenshot?:boolean; network?:boolean };
};

type TargetIR = {
  by: 'role'|'testid'|'label'|'placeholder'|'text'|'css'|'href'|'row';
  // role:{role,name,exact} css:{selector} text:{text,exact} row:{table,keyColumn,key,action}
  candidates: Array<Record<string, unknown>>;  // 依次尝试
};
```

### 5.3 定位解析（补齐 ego 的 `loc=` 窄子集）

ego 只支持 `role/css/href`。框架提供**定位解析器**，把 8 个定位族统一落到 ego：

| IR 定位族 | 解析方式（不魔改 ego） |
|---|---|
| `role` | 直接 `loc=role:<role>[name="..."]` |
| `css` / `href` | 直接 `loc=css:` / `loc=href:` |
| `testid` | `evaluate` 找 `[data-testid=...]` → 打 `data-nltest` 标记 → `loc=css:[data-nltest="..."]` |
| `label` / `placeholder` / `text` | `evaluate` 按 `aria-label`/`placeholder`/文本匹配 → 打标记 → `loc=css` |
| `row`（表格行内操作） | `evaluate` 按 key 列匹配行 → 行内目标按钮打标记 → `loc=css`（实测「缺省账户行编辑」可行） |

> 标记属性名 `data-nltest` 由框架注入，执行后不清理（页面刷新即消失），**不修改业务代码**。

### 5.4 断言实现（ego 无 expect）

```js
// 框架断言：轮询直到满足或超时
async function assertText(page, target, expected, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let actual;
  while (Date.now() < deadline) {
    actual = await readText(page, target);   // evaluate 或 snapshot
    if (actual === expected) return;
    await page.waitForTimeout(150);
  }
  throw new AssertionError({ kind:'text', target, expected, actual });
}
```

支持：`text/visible/value/url/title/count/aria/row`（row = 表格某行某列值）。失败信息含 expected/actual/定位器，供 Agent 下一轮修复。

### 5.5 执行协议（规避三个坑）

```js
// entry.mjs（框架生成，内容恒定）
const session = JSON.parse(await (await import('node:fs/promises')).readFile(process.argv[2], 'utf8'));
const { runSteps } = await import('file:///.../runtime/executor.mjs');
await runSteps(session);
```

- 输入：会话 JSON 文件（绝对路径），**不用 env**（K3）。
- 输出：结果文件 + 日志走 stderr（K2）。
- ESM：入口用 `import` 触发（K1）；或整体 `async IIFE`。
- 调用：`spawn(ego-browser.exe, ['nodejs'], { stdio:['pipe','pipe','pipe'] })`，stdin 传入口脚本。

### 5.6 跨轮次会话（长流程）

实测三种方式，**选定「Space 名称重新附着」**：

| 方式 | 结果 | 结论 |
|---|---|---|
| `--session` | 顶层变量名跨调用冲突（`Identifier 'x' already declared`） | ❌ 不用 |
| `--sdk-path` | **替换**官方 SDK，丢失 `page.snapshot()` 等高级 API | ❌ 不用 |
| **Space 名称重附着** | 新进程 `taskSpace(name)` 取回同 Space，页面/标题保留 | ✅ 采用 |

因此每轮执行都是**新进程**，框架按 `spaceName` 重新附着；需要跨轮保留的运行时状态写 `session.json`。

### 5.7 人机接管（验证码/登录/授权）

```
遇到 human 步骤 → task.handOff() → 结果标 needs_human（含截图/当前 URL）
   ↓（人在浏览器里操作，或 Agent 截图识别后填入）
Agent/人确认 → takeOverTaskSpace(spaceId) → 继续后续步骤
```

- 实测：BPM 验证码区域截图 110×34，内容可读；Agent 可视觉识别后填入。
- **纪律**：接管期间不伪造通过；超时则标 `needs_human` 并停止，不重试绕过。

---

## 6. 证据与报告

### 6.1 每次会话产物

```
runs/<sessionId>/
├─ session.json          # 步骤序列 + 每步 status/duration/error/断言结果
├─ steps.jsonl           # 逐步骤事件流（含 Agent 决策）
├─ evidence/
│  ├─ snapshots/step-01.yml …
│  ├─ screenshots/step-01.png …
│  ├─ console.txt
│  ├─ network.json       # page.events() 归一化
│  └─ trace.json         # Tracing.start/end + IO.read
└─ report.html
```

### 6.2 证据采集（全部原生）

| 证据 | 原生手段 | 备注 |
|---|---|---|
| 快照 | `page.snapshot()` | 默认视口；`full_page` / `subtree` 可选 |
| 截图 | `page.screenshot({path, clip})` | 元素级用 `clip`（验证码实测可用） |
| console | `page.cdp("egoAutomated.disable")` + `Runtime.enable` + `page.events()` | 默认隐藏，需显式开启 |
| 网络 | `page.events()` 的 `Network.*` | 含 URL/状态/时间戳；响应体用 `Network.getResponseBody` |
| trace | `Tracing.start/end` + `IO.read` | 实测导出 61KB JSON |

### 6.3 登录态（首次测试的核心）

| 场景 | 方案 |
|---|---|
| 首次测试（人已登录） | 直接用 ego 导入的真实 profile（SSO 状态天然保留） |
| 需要导出给其他会话 | `document.cookie`（非 httpOnly）+ `DOMStorage.getDOMStorageItems`（localStorage）→ 自建 state |
| httpOnly cookie | ego 原生**禁止读取**；只能靠人机接管或 Playwright-over-CDP（**不在本框架范围**） |
| 会话隔离 | 每次会话 `createProfile` 新建 profile；结束按 origin 清理 |

---

## 7. skill 设计（参考 pw-auto-test，独立交付）

### 7.1 skill 结构

```
skills/nl-ego-test/
├─ SKILL.md                    # ≤400 行：编排流程 + 硬边界
├─ references/
│  ├─ nl-case-format.md        # 用例 Markdown 语法（含资信开户示例）
│  ├─ asset-hierarchy.md       # 数据集/语义的公共级与用例级、解析优先级、覆盖与影响面
│  ├─ semantics.md             # 业务语义编写与引用
│  ├─ step-ir.md               # StepIR 字段与定位族
│  ├─ human-handoff.md         # 验证码/登录/授权的处理规范
│  ├─ evidence.md              # 证据采集与解读
│  └─ troubleshooting.md       # ego 错误码 → 修复建议
├─ scripts/
│  ├─ api.mjs                  # 调框架 HTTP API（零依赖）
│  └─ verify.mjs               # 只读自检
└─ templates/
   ├─ plan.md                  # 规划模板
   └─ generate.md              # 生成 StepIR 模板
```

### 7.2 skill 主流程（Agent 视角）

```
1. 预检：GET /api/health → GET /api/meta（ego 版本、能力）
2. 读用例：GET /api/cases/{id} → 返回 NLCase（行序列、变量、语义展开结果）
3. 建会话：POST /api/sessions {caseId, spaceName} → 返回 spaceId/page
4. 逐行落地（循环）：
   a. GET /api/sessions/{id}/snapshot → 页面事实
   b. Agent 生成 StepIR（动作 + 定位 + 断言）
   c. POST /api/sessions/{id}/steps → 框架执行 → 返回结果/证据
   d. 失败 → 读 error/evidence → 修正 StepIR（≤3 次）
   e. human 步骤 → 提示用户接管 → 等待确认 → 继续
5. 收尾：POST /api/sessions/{id}/finish → 生成报告
6. 通过 → POST /api/cases/{id}/promote（可选：把 StepIR 固化为可重放计划）
```

### 7.3 skill 硬边界（写进 SKILL.md）

- **禁止**修改 ego 安装目录、禁止 `ego-browser upgrade`（除非用户明确要求）。
- **禁止**把账号/密码/验证码写进日志或提交到仓库；凭据只走 `{{变量}}` 或人工输入。
- **禁止**在未授权情况下 `claimTaskSpace` 用户空间。
- **禁止** `Network.clearBrowserCookies` 等 profile 级清空（会毁掉用户所有登录态）。
- **必须**在 human 步骤显式停下，不得猜测验证码或绕过。

---

## 8. 补齐清单

### P0（闭环必需）

| # | 补齐项 | 验收 |
|---|---|---|
| P0-1 | **用例解析器**：兼容资信开户现有 Markdown（步骤/预期/【参数】） | 解析 `资信开户.md` 得到 15 步 + 2 条预期；行号正确 |
| P0-2 | **业务语义 + 资产层级解析**：`.semantic.md` 参数化 + L0–L3 最近优先 + 同名覆盖 + `@层级` 显式引用 | 公共语义被 2 个用例引用时展开一致；同名覆盖记录 `resolvedFrom/shadowed`；同层重名报 `ASSET_AMBIGUOUS` |
| P0-2b | **资产引用扫描**：`GET /api/assets/{name}/references` | 修改公共语义前能列出全部受影响用例 |
| P0-3 | **StepIR + 定位解析器**（8 定位族 → ego） | testid/label/placeholder/row 均能落到 `loc=css:[data-nltest]` |
| P0-4 | **断言库**（text/visible/value/url/title/count/aria/row） | 失败信息含 expected/actual；轮询可配 |
| P0-5 | **执行器**：StepIR → ego 脚本 → spawn → 结果文件 | 完整跑通 1 个 3 步用例；协议三坑规避 |
| P0-6 | **会话管理**：Space 名称重附着 + 人机接管 | 跨轮次取回同 Space；handOff 后标 needs_human |
| P0-7 | **证据包**：snapshot/screenshot/console/network/trace | 每次会话产出 6 类证据 |
| P0-8 | **skill 交付** | 外部 agent 按 SKILL.md 能独立驱动一个用例 |

### P1（可用性）

| # | 补齐项 | 验收 |
|---|---|---|
| P1-1 | 数据集：`files`（附件）+ `table`（CSV 逐行） | 资信开户附件上传成功；CSV 多行逐行执行 |
| P1-2 | 跨系统多标签页（中台 + BPM） | 同一 Space 两页各自操作，互不干扰 |
| P1-3 | 错误分类：`EGO_*` / `ElementResolutionError` / `Stale ref` / `matched 0 elements` | 失败给出中文修复建议 |
| P1-4 | 重试策略：瞬时错误重试，永久错误不重试 | 与 ego 的 `transient/permanent` 对齐 |
| P1-5 | 报告 UI（可选）：步骤时间线 + 证据预览 | 可查看每步快照/截图 |
| P1-6 | 用例集目录同步（参考 pw-auto workspace 机制） | 目录即源，幂等 |

### P2（增强）

| # | 补齐项 |
|---|---|
| P2-1 | 视频（`Page.startScreencast` + ffmpeg） |
| P2-2 | 录制转 StepIR（参考 ego issue #877） |
| P2-3 | 批量执行（多进程并行，实测可行） |
| P2-4 | 与 CI 集成（仅 Windows/macOS，ego 无 Linux） |

---

## 9. 关键设计决策

| 决策 | 选择 | 理由 |
|---|---|---|
| D1 框架独立性 | **独立框架，不并入 pw-auto** | 用户明确要求；两者目标不同 |
| D2 执行器 | **ego-browser CLI（spawn）** | 官方入口，稳定；不用 `--sdk-path`（会替换 SDK） |
| D3 NL→执行 | **外部 Agent 生成 StepIR，框架执行** | 不内置 LLM；StepIR 可审计/可重放 |
| D4 跨轮会话 | **Space 名称重附着** | `--session` 变量冲突、`--sdk-path` 丢 API |
| D5 定位 | **多候选 + `data-nltest` 标记** | 补齐 ego 窄定位族，不改业务代码 |
| D6 断言 | **框架自建轮询断言** | ego 无 expect；用 `evaluate`/`waitForFunction` |
| D7 登录态 | **真实 profile 优先；导出仅非 httpOnly** | ego 读 cookie 被禁；不引入 Playwright 依赖 |
| D8 隔离 | **每会话独立 profile** | Space 不隔离 cookie（官方明示） |
| D9 人机接管 | **一等步骤 + 超时 + 不伪造** | 首次测试本质允许人介入 |
| D10 证据 | **6 类原生证据，统一目录** | 便于 Agent 诊断与人工复核 |
| D11 资产层级 | **目录即层级，最近优先，下层覆盖上层** | 数据集/语义既可公共复用也可用例私有；不引入额外注册表 |
| D12 公共资产变更 | **引用扫描 + 影响面门禁** | 公共语义被多用例引用，改前必须知道影响谁 |

---

## 10. 风险与限制

| # | 风险 | 缓解 |
|---|---|---|
| R1 | ego 读 cookie 被禁 | 首次测试直接用真实 profile；导出只做非 httpOnly |
| R2 | Space 不隔离 cookie | 每会话独立 profile；禁止 profile 级清空 |
| R3 | ref 易失效 | 跨步骤一律用定位解析，不用 `@ref` |
| R4 | `loc=` 定位族窄 | 定位解析器 + `data-nltest` 标记 |
| R5 | 默认动作超时 3s | 每步显式 timeout；优先 `waitFor*` |
| R6 | 无 headless/Linux | 仅 Windows/macOS 本地运行；不承诺 CI |
| R7 | 验证码需人/视觉 | human 步骤 + 截图；不猜 |
| R8 | 版本漂移（app/SDK/指南） | 启动自检版本；锁定 app 版本 |
| R9 | 脚本协议坑 | 固定入口 + 结果文件 + ESM 检测 |
| R10 | 业务系统不稳定 | 失败重试 + 证据留痕，不静默通过 |
| R11 | 公共语义/数据集被误改，波及多个用例 | 引用扫描 + 变更前影响面门禁；展开结果保留 `resolvedFrom/shadowed` 审计 |

---

## 11. 落地路线

| 阶段 | 目标 | 交付 |
|---|---|---|
| **S0 验证**（3–5 天） | 用 `资信开户.md` 跑通前 6 步（登录→菜单→新增→选客户→填额度→细单编辑） | 1 份 session.json + 证据；验证定位/断言/上传 |
| **S1 最小闭环**（2 周） | 完整 15 步（含 BPM 审批 + 人机验证码）；公共语义被 ≥2 个用例复用 | P0-1~P0-8（含 P0-2b） |
| **S2 可用性**（2 周） | 数据集、跨系统、错误分类、报告 | P1-1~P1-6 |
| **S3 增强**（按需） | 视频、录制、批量、CI | P2 |

**S0 判定标准**：资信开户前 6 步能在 ego 上稳定重放（3 次连续成功），且登录/选客户/表格编辑/附件上传四类难点全部通过 → 方案成立。

---

## 12. 附录：实测证据索引

| 验证项 | 结果 |
|---|---|
| 中台 SSO 可达 | `curl` 200；ego 打开后跳转 SSO，快照含企业ID/账号/密码/登录按钮 |
| BPM 可达 | 302 → `idm.example.com` 登录页；快照含账号/密码/验证码输入框 |
| 验证码截图 | 元素级 `clip` 110×34，内容清晰（识别出 `4a29`） |
| 跨系统双标签 | 同一 Space 同时打开中台 + BPM，各自快照正常 |
| 表格行内操作 | 「缺省账户」行编辑、「非缺省」行删除均成功 |
| 右键菜单 | `click(button:'right')` 触发 contextmenu |
| 附件上传 | `setInputFiles` 与 `waitForFileChooser` 两条路径均成功 |
| 人机接管 | `handOff` 后动作被拒（`EGO_TASK_SPACE_USER_IN_CONTROL`）；`takeOver` 后恢复 |
| 跨轮次重附着 | 新进程 `taskSpace(name)` 取回同 Space，标题保留 |
| `--sdk-path` | **替换**官方 SDK（`page.snapshot` 丢失）→ 不采用 |
| `--session` | 顶层变量名冲突 → 不采用 |
| 脚本协议 | CJS 默认（顶层 await 报错）、输出走 stderr、env 不转发 |
