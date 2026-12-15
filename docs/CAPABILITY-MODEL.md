# 框架能力模型（通用、完整）

> 定位：**这是一个完整的 Web 自动化测试框架**，不是某个用例的脚本集合。
> 资信开户只是首个联调样本；框架的能力面按「通用 Web 测试需求」设计，通过 ego lite 官方原生能力落地。
> 原则：**动作/断言/机制按通用需求定义；具体用例只使用其中的子集。**

**当前实现（`node src/cli.mjs capabilities`）**：动作 **85** 个 / 断言 **34** 个 / 定位族 **12** 个 / 12 个动作分组。
**通用回归**：`node scripts/generic-regression.mjs` → 103 步（102 通过 + 1 项预期软失败）。
**套件回归**：`node src/cli.mjs suite tests/fixtures/suite.json` → 3 测试 / 5 行（含数据驱动）全过。
**单测**：155 项；**原生能力回归**：26 项（需 ego）。

---

## 1. 分层

```
┌──────────────────────────────────────────────────────────────┐
│ L4 资产层   用例 NL · 业务语义 · 数据集（公共级/用例级）        │
├──────────────────────────────────────────────────────────────┤
│ L3 编排层   计划 · 数据驱动 · 重试 · 钩子 · 人机接管 · 报告     │
├──────────────────────────────────────────────────────────────┤
│ L2 语义层   StepIR：动作 / 定位 / 断言 / 等待 / 证据           │
├──────────────────────────────────────────────────────────────┤
│ L1 适配层   定位解析 · 交互升级 · 组件适配（表格/下拉/弹窗…）    │
├──────────────────────────────────────────────────────────────┤
│ L0 执行层   ego lite 官方原生 API + CDP 直通（不魔改）          │
└──────────────────────────────────────────────────────────────┘
```

**关键**：L2 的动作/断言词表是**框架契约**（`src/core/actions.mjs`、`assertions.mjs`），与具体前端无关；L1 负责把通用语义适配到不同前端组件（`src/ego/runtime/locator.mjs`、`executor.mjs`）。

---

## 2. 动作词表（85 个）

> 「ego 承载」列写的是官方原生 API 或 CDP 命令，**没有任何私有补丁**。
> ✅ = 已实现并有回归覆盖；🟡 = 已实现，待补更多场景测试。

### 2.1 导航（4）

| 动作 | ego 承载 | 状态 |
|---|---|---|
| `goto` | `page.goto` | ✅ |
| `reload` | `page.reload` | ✅ |
| `goBack` | `evaluate(history.back())` | ✅ |
| `goForward` | `evaluate(history.forward())` | ✅ |

### 2.2 元素交互（17）

| 动作 | ego 承载 | 状态 |
|---|---|---|
| `click` | `page.click`（含升级） | ✅ |
| `dblclick` | `page.dblclick` | ✅ |
| `rightclick` | `page.click({button:'right'})` | ✅ |
| `hover` | `page.hover` | ✅ |
| `fill` | `page.fill` + 值校验 + 升级 | ✅ |
| `clear` | `page.fill('')` | ✅ |
| `type` | `page.keyboard.type` | ✅ |
| `press` | `page.press` / `keyboard.press` | ✅ |
| `select` | `page.selectOption` | ✅ |
| `check` / `uncheck` | `page.click` + 状态校验 | ✅ |
| `focus` / `blur` | `page.focus` / `evaluate(blur)` | ✅ |
| `scrollIntoView` | `evaluate(scrollIntoView)` | ✅ |
| `dragTo` | `page.dragAndDrop` | ✅ |
| `setInputFiles` | `page.setInputFiles` | ✅ |
| `dispatchEvent` | `evaluate(dispatchEvent)` | ✅ |

### 2.3 键盘（6）

`keyboardDown` / `keyboardUp` / `keyboardPress` / `keyboardType` / `insertText` / `paste` —— 全部 `page.keyboard.*` ✅

### 2.4 鼠标（6）

`mouseMove` / `mouseClick` / `mouseDown` / `mouseUp` / `mouseWheel`（`page.mouse.*`）✅
`tap`（CDP `Input.dispatchTouchEvent`）✅

### 2.5 页面与标签（12）

`newPage` / `switchPage`（label/active/url）/ `closePage` / `tabs` / `adopt` / `release` / `screenshot` / `snapshot`（only_within_viewport/full_page/subtree+root）/ `info` / `pdf` / `mhtml` ✅

> `tabs`/`adopt`/`release`/`userPage` 承载 ego 原生多标签与所有权；`switchPage` 支持 active/url 匹配并自动 adopt 未管理标签。

### 2.6 等待（9）

`waitForSelector` / `waitForFunction` / `waitForLoadState` / `waitForTimeout` / `waitForURL` / `waitForResponse` / `waitForRequest` / `waitForDownload` / `waitForPopup` ✅

### 2.7 对话框（3）

`acceptDialog` / `dismissDialog` / `uploadFileChooser` ✅

### 2.8 网络（4）

`mockRoute`（CDP `Fetch.*`）/ `unmockRoute` / `blockURLs`（`Network.setBlockedURLs`）/ `recordNetwork`（`page.events()` → HAR 子集）✅

### 2.9 存储（7）

`getCookie` / `setCookie` / `clearOrigin` / `getLocalStorage` / `setLocalStorage` / `saveStorageState` / `loadStorageState` ✅
> 注：ego 原生**禁止读取 httpOnly cookie**，`saveStorageState` 只含非 httpOnly 部分，结果里显式标注。

### 2.10 仿真（10）

`setViewport` / `setTimezone` / `setLocale` / `setUserAgent` / `setGeolocation` / `setMedia` / `setOffline` / `setPermission` / `setClock` / `addInitScript` ✅

### 2.11 代码与人机（4）

`evaluate` / `fetch`（页面内认证 fetch）/ `handoff` / `waitForControl` ✅
> `assert` 是特殊动作（统一断言入口），不计入动作词表，见 §3。

### 2.12 稳健性（4）

| 动作 | 说明 | ego 承载 | 状态 |
|---|---|---|---|
| `waitForHealthy` | 等待页面健康：无渲染错误 + 无前端模块错误 + 就绪元素 + 可选最小行数 | `waitForFunction` + `evaluate` | ✅ |
| `reloadUntilHealthy` | 重载直到页面健康（应对 SPA/微前端加载时序） | `page.reload` + `waitForHealthy` | ✅ |
| `startScreencast` | 开始录屏（帧落盘），需窗口可见 | CDP `Page.startScreencast` | ✅ |
| `stopScreencast` | 停止录屏 + 写 manifest；无帧时诚实标 `degraded` | CDP `Page.stopScreencast` + 可选 ffmpeg | ✅ |

> 这两个动作与具体前端无关：错误文案、就绪元素、行数阈值都可配置。实测用于处理业务系统偶发的「微应用渲染错误」。

---

## 3. 断言词表（34 个）

> 全部按 Web-First 语义：轮询直到满足或超时；失败信息含 expected/actual。

### 3.1 元素（17）

| 断言 | 说明 |
|---|---|
| `text` | 文本包含 |
| `exactText` | 文本严格等于 |
| `value` | 输入框值 |
| `attribute` | 属性值（需 `name`） |
| `css` | 计算样式（需 `property`） |
| `class` | class 包含 |
| `visible` / `hidden` | 可见/隐藏 |
| `attached` / `detached` | 挂载/移除 |
| `enabled` / `disabled` | 可用/禁用 |
| `checked` | 勾选状态 |
| `editable` | 可编辑 |
| `focused` | 聚焦 |
| `inViewport` | 在视口内 |
| `count` | 匹配数量 |

### 3.2 页面（3）

`url` / `title`（包含匹配）/ `tabActive`（活动标签标题）

### 3.3 表格（4）

`row`（按 key 列匹配行，读指定列）/ `rowCount` / `tableCell`（表头列 + 多列行键）/ `rowByKey`（按多列键匹配整行文本）

### 3.4 网络与控制台（5）

`requestMade` / `responseStatus` / `responseBody` / `noConsoleErrors` / `consoleContains`

### 3.5 业务（3）

`noBusinessError`（自动识别「不允许/失败/错误/异常/不能…」类提示）/ `businessMessage` / `businessErrorEvidence`（附最近相关接口响应）

### 3.6 自定义与视觉（2）

`predicate`（页面内表达式返回真值）/ `visual`（基线截图比对，需 `name`）

---

## 4. 定位模型（12 族）

### 4.1 定位族

| 族 | ego 原生 | 适配方式 |
|---|---|---|
| `role` | ✅ `loc=role:` | 直接 |
| `css` | ✅ `loc=css:` | 直接 |
| `href` | ✅ `loc=href:` | 直接 |
| `xpath` | ✅ `xpath=` | 直接 |
| `text` | ✅ | `evaluate` 匹配 → 打标记 → `loc=css` |
| `testid` | ✅ | 同上 |
| `label` | ✅ | aria-label / label[for] / 包裹 label |
| `placeholder` | ✅ | placeholder 属性匹配 |
| `alt` / `title` | ✅ | 属性匹配 |
| `row` | ✅ | 表格行内定位（含固定列副本处理） |
| `frame` | ✅ | `{by:"frame", index/name/url/selector, then:{...}}` 限定 iframe 作用域；ego 的 `loc=css`/`loc=role` 本身会自动穿透同源 iframe |
| 多候选 | ✅ | `candidates[]` 按序尝试 |

### 4.2 定位优先级（自动）

```
role(+name) → testid → label/placeholder → text → css/xpath → 坐标（最后手段）
```

### 4.3 组件适配（前端无关）

按「组件行为模式」定义**通用策略**，不绑定任何 UI 库：

| 模式 | 识别特征 | 通用策略 |
|---|---|---|
| **表格/网格** | `table`/`tr`/`td`、`role=grid` | 按 key 列匹配行 → 行内定位；处理固定列 DOM 副本（同 rowid 多副本，优先含可见目标的） |
| **虚拟滚动表格** | 行数随滚动变化 | 先滚动到目标行再定位 |
| **下拉/选择器** | `role=combobox`、popup 列表 | 点击展开 → 等待选项 → 点选项 |
| **日期选择器** | 日历弹层 | 打开 → 定位日期单元格 → 确认 |
| **弹窗/对话框** | `role=dialog`、遮罩层 | 等待可见 → 作用域限定在弹窗内 → 操作 → 关闭 |
| **树/级联** | `role=tree`、层级节点 | 逐级展开 |
| **上传** | `input[type=file]` 或文件选择事件 | 直接 setInputFiles / waitForFileChooser |
| **iframe** | `iframe` 元素 | snapshot subtree / frame 定位 |
| **富文本** | `contenteditable` | 点击 → 键盘输入 / paste |

### 4.4 交互升级（前端无关的鲁棒性机制）

同一动作按阶梯自动升级，直到成功或超时：

```
R0 语义定位 + DOM 动作（最快）
R1 语义定位 + 真实鼠标事件（page.mouse.click 坐标）
R2 可交互祖先/子元素重试
R3 键盘操作（focus + Enter）
R4 坐标兜底（截图/视觉，规划中）
```

**触发条件**：动作后 `step.verify` 未通过（如选择未生效、值未写入、弹窗未打开）。
**证据**：每级升级都记录 `escalationRound` 与原因，报告可见。

> 这条机制是「适应不同前端」的核心：不假设某个组件库响应 DOM click，而是按**效果**自动升级。
> 实测：vxe-table 的 radio 必须用真实鼠标事件，R0 失败后 R1 成功。

---

## 5. 测试机制

| 机制 | 说明 | 状态 |
|---|---|---|
| **步骤超时** | 每步可配 `timeoutMs`，默认分级（动作 5s / 导航 20s / 断言 5s） | ✅ |
| **交互升级** | R0→R3 自动升级 + 记录；无 `verify` 时默认效果探针（DOM/URL/目标状态/原生对话框/新页签） | ✅ |
| **失败取证** | 自动采集 snapshot / 可交互元素清单 / console / network | ✅ |
| **错误分类** | 15 类（定位/歧义/无效果/超时/导航/断言/网络/鉴权/业务/前端模块缺陷/能力不可用/人工接管/页面未就绪/环境/未知） | ✅ |
| **优雅降级** | 环境能力不可用时降级（如截图→快照）并标记 `degraded` | ✅ |
| **数据驱动** | CSV/JSON 数据集逐行执行；`{{列}}` 变量；未解析变量显式记录 | ✅ |
| **套件与钩子** | 套件文件；beforeAll/beforeEach/afterEach/afterAll | ✅ |
| **重试** | 测试级重试；重试后通过记为 `flaky` | ✅ |
| **筛选** | 按标签（`--tag`）/名称（`--grep`）过滤 | ✅ |
| **报告** | 控制台摘要 + JSON（机器）+ HTML（人看）；证据路径脱敏 | ✅ |
| **业务语义** | 可复用步骤组 + 参数 + 层级解析；工作区边界内解析 | ✅ |
| **服务安全** | 仅本机 Host / 本机 Origin；写请求强制 JSON；未知变量执行前报错 | ✅ |
| **会话治理** | 活跃上限（429）+ 重启后从 `runs/<id>/session.json` 恢复查询 | ✅ |
| **StepIR 校验** | 纯静态校验（动作/断言/必填字段/多候选/数字范围/visual 参数） | ✅ |
| **人机接管** | `handoff` / `waitForControl` | ✅ |
| **环境隔离** | 每会话独立 Space；origin 级清理 | ✅ |
| **串行/并行** | 串行 + 多进程并行（`--concurrency N`，并发单位是测试） | ✅ |
| **事件泵** | 统一 drain `page.events()`（消耗式），证据/断言/健康检查/录屏共用，避免互相偷事件 | ✅ |
| **证据落盘** | `runs/<sessionId>/evidence/`（snapshot/console/network/interactive/screenshot/trace）+ `session.json` / `steps.jsonl` / `report.html` | ✅ |
| **重试分级** | 瞬时错误（TIMEOUT/NAVIGATION/NETWORK/PAGE_UNHEALTHY）重试；永久错误（断言/定位/系统缺陷）不重试 | ✅ |
| **录制** | 会话导出可重放计划（`GET /api/sessions/{id}/plan`）；CLI `run --record` | ✅ |
| **视觉基线** | 截图对比：基线创建/比对/差异图/尺寸校验/容差（零依赖 PNG 编解码） | ✅ |

---

## 6. 错误分类

| 类别 | 判定依据 | 处理 |
|---|---|---|
| `LOCATOR_NOT_FOUND` | 全部候选未命中 | 重试/升级定位 |
| `LOCATOR_AMBIGUOUS` | 多命中 | 收紧定位（exact/filter/nth） |
| `ACTION_NO_EFFECT` | 动作后状态未变 | 升级交互（R1→R3） |
| `TIMEOUT` | 等待超时 | 区分「慢」与「不出现」 |
| `NAVIGATION` | 导航中断/上下文销毁 | 等待后重试 |
| `ASSERTION_MISMATCH` | 断言 expected≠actual | 人工判断是产品还是用例 |
| `NETWORK` | 请求失败/状态码异常 | 查环境/后端 |
| `AUTH` | 跳登录页/401/403 | 修登录态 |
| `BUSINESS_RULE` | 业务提示拦截 | 换数据或确认规则 |
| `HUMAN_CONTROL` | 用户接管中 | 等待/恢复 |
| `ENVIRONMENT` | 浏览器/ego/网络不可用 | 预检 |
| `PAGE_UNHEALTHY` | 页面渲染错误/未就绪 | 用 `reloadUntilHealthy` 重载，或确认系统状态 |
| `UNKNOWN` | 未命中规则 | 交人工 |

---

## 7. 与具体前端的解耦

**框架不假设**：
- 页面用哪个 UI 库（Element/VXE/AntD/原生）
- 组件响应 DOM click 还是真实鼠标事件
- 表格是否虚拟滚动、是否有固定列副本
- 弹窗是 `el-dialog` 还是 `vxe-modal` 还是原生 `<dialog>`

**框架提供**：
1. 通用定位族 + 多候选
2. 交互升级阶梯（按效果，不按组件库）
3. 组件模式适配（9 类）
4. 业务提示捕获
5. 失败快照与元素清单（辅助定位）

**扩展点**：某类组件需要特殊处理时，通过适配器注册扩展，不改核心执行器。

---

## 8. 验收

**通用回归**（不依赖业务系统）：

```bash
# 103 步能力回归
node scripts/generic-regression.mjs

# 套件（含数据驱动 3 行 + 报告）
node src/cli.mjs suite tests/fixtures/suite.json --html report.html --json report.json

# 单测
node --test "tests/*.test.mjs"
```

**套件文件格式**：

```json
{
  "name": "资信中心",
  "defaults": { "retries": 1, "tags": ["smoke"] },
  "tests": [
    {
      "name": "开户查询",
      "steps": [ { "id": "s1", "action": "goto", "url": "..." } ],
      "dataset": "数据集/客户.csv",
      "options": { "retries": 2, "tags": ["regression"] }
    },
    {
      "name": "由 NL 用例驱动",
      "nlCase": "测试用例/资信开户.md"
    }
  ]
}
```

**框架「完整」的判定标准**：
1. 动作词表覆盖常见 Web 测试动作（≥60）且全部可执行 —— **85**
2. 断言词表覆盖元素/页面/表格/网络/控制台/业务/视觉（≥25）—— **34**
3. 定位族 ≥10，含多候选、iframe 与优先级 —— **12**
4. 交互升级与组件适配与具体 UI 库无关 —— **已实现 R0–R3**
5. 机制层具备：超时/重试/数据驱动/套件钩子/筛选/证据/报告/错误分类/降级/语义/校验/人机接管/隔离 —— **已实现**
6. 新用例只需写 NL 与 StepIR/套件文件，不需要改框架代码 —— **是**
