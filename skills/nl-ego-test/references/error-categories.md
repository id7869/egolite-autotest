# 错误分类与修复建议

框架把失败归为 17 类（`error.category`），每类有明确的修复方向。

| 分类 | 判定依据 | 含义 | 修复方向 |
|---|---|---|---|
| `LOCATOR_NOT_FOUND` | 全部候选未命中 / `matched 0 elements` | 元素不存在或定位写错 | 回探查页面，换更稳的定位（role+name / label / testid / ref）；确认是否在 iframe 或弹窗内 |
| `LOCATOR_AMBIGUOUS` | 多命中 | 定位器匹配到多个元素 | 收紧：`exact:true`、`nth`、`hasText`、`row` 的 `keyColumn` |
| `ACTION_NO_EFFECT` | 动作执行但状态未变 | 组件不响应 DOM 动作 | 加 `verify` 让框架升级交互；或换动作（`click`→`press Enter`）；vxe/复杂表格常需真实鼠标事件 |
| `TIMEOUT` | 等待/动作超时 | 慢 或 永远不出现 | 慢 → 调 `timeoutMs`；不出现 → 改等待条件或定位 |
| `NAVIGATION` | 导航中断 / 上下文销毁 | 页面跳转打断操作 | 操作后补 `waitForURL` / `waitForLoadState` |
| `ASSERTION_MISMATCH` | expected≠actual | 断言不成立 | 看 `expected`/`actual`：产品变了改断言，用例写错改用例；业务断言失败会附最近接口响应 |
| `NETWORK` | `net::ERR_*` / ECONN / 5xx | 网络或后端异常 | 查环境/代理/后端；必要时 `mockRoute` 打桩 |
| `AUTH` | 跳登录页 / 401 / 403 | 登录态失效 | 重新登录或刷新 storageState |
| `BUSINESS_RULE` | 业务提示（不允许/失败/请填写…） | 业务规则拦截 | 换数据，或确认这是预期规则 |
| `CAPABILITY_UNAVAILABLE` | CDP/官方 API 缺失 | 当前 ego 版本不具备该能力 | 跳过该步、升级 ego，或改用替代动作 |
| `FETCH_STATUS_MISMATCH` | `expectStatus` 不符 | `fetch` 动作拿到的状态码不符 | 确认接口/权限/参数；这是数据或环境问题 |
| `FRONTEND_MODULE_ERROR` | `Cannot find module` / `ChunkLoadError` / `Failed to resolve module` | **系统缺陷**：前端构建缺模块 | 不是用例问题，报给开发；框架自动标 `systemDefect: true` |
| `PAGE_UNHEALTHY` | 渲染错误 / 页面未就绪 | SPA/微前端加载时序 | 用 `reloadUntilHealthy` 重载；仍失败则确认系统是否故障 |
| `PAGE_UNRESPONSIVE` | `EGO_PAGE_UNRESPONSIVE` / `EGO_PAGE_EVALUATION_TIMED_OUT` | 页面挂起或 evaluate 安全超时 | 页面可能需 `reload`；evaluate 结果可能仍有迟到副作用（`mayHaveLateEffects`） |
| `HUMAN_CONTROL` | `EGO_TASK_SPACE_USER_IN_CONTROL` | 控制权在用户 | 等用户完成，再 `takeOverTaskSpace` 恢复 |
| `ENVIRONMENT` | ego/浏览器不可用 / 页面已关闭 | 执行环境问题 | 检查 ego 是否运行、窗口是否可见（截图需窗口） |
| `BLOCKED` | `dependsOn` 上游未通过 | 依赖步骤未执行 | 先修复上游；不要用用例硬凑 |
| `STEP_DEPENDENCY_UNKNOWN` | 校验期：依赖 id 不存在/不是前序 | StepIR 写错 | 修正 dependsOn（同批前序或已提交/历史步骤） |
| `STEP_DEPENDENCY_INVALID` | 校验期：依赖自身 | StepIR 写错 | 去掉自依赖 |
| `UNKNOWN` | 未命中规则 | 未知 | 读完整 message + evidence，必要时补规则 |

## 判读顺序

1. 先看 `status=failed` 的**第一个**步骤（后续失败多为连锁）
2. 看 `error.category` 与 `error.message`
3. 看 `escalation`：升级到第几轮、每轮结果
4. 看 `evidence`：`url` / `title` / `interactive`（当时可交互元素清单）/ `console` / `network`
5. 看 `degraded`：是否有能力降级导致判据变化

## 常见误判

| 现象 | 不要误判为 | 实际 |
|---|---|---|
| 元素存在但点击无效 | 产品缺陷 | 组件不响应 DOM click（`ACTION_NO_EFFECT`），先升级交互 |
| 断言文本差一个字 | 产品变更 | 先确认是否空格/换行/全半角差异（框架已归一化空白） |
| 请求 404 | 用例错 | 先确认路由/环境，再看是否该用 `mockRoute` |
| 截图失败 | 框架缺陷 | ego 窗口未显示时截图会挂起（issue #620），保持窗口可见 |
