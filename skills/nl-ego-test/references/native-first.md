# 原生优先定位与动作回执

> 原则：ego 原生能稳定完成的，框架不重复造轮子；框架只在原生能力不足时兜底。

## 1. 定位族与解析顺序

| 定位 | 写法 | 解析方式 |
|---|---|---|
| **ref** | `{ "ref": "@21" }` | 直接用 ego snapshot ref，最快、最稳（同文档内有效，导航/重渲染后失效） |
| role | `{ "by":"role", "role":"button", "name":"新增" }` | 原生 `loc=role:button[name="新增"]` |
| role 子串 | `{ "by":"role", "role":"button", "name":"新增", "exact":false }` | 原生 `loc=role:... [name*="..."]` |
| css | `{ "by":"css", "selector":".el-button" }` | 原生 `loc=css:`（ego 会搜索 open shadow root） |
| xpath / href | `{ "by":"xpath", ... }` / `{ "by":"href", ... }` | 原生 |
| text | `{ "by":"text", "text":"保存", "exact":true }` | 框架 mark（先做可交互祖先归一） |
| label | `{ "by":"label", "text":"客户名称" }` | 框架 mark（`aria-label`/`<label for>`） |
| testid | `{ "by":"testid", "testId":"submit" }` | 框架 mark |

**收紧歧义**：

```json
{ "by":"role", "role":"tab", "name":"资信开户申请", "nth": 0 }
{ "by":"role", "role":"button", "hasText":"开户" }
```

- `nth`：命中多个时选择第 N 个（-1 = 最后一个）。适合「资信开户申请」vs「资信开户申请(批量)」。
- `hasText`：在角色命中集合里再按文本子串过滤。
- `ref` 失效后会报 `Stale ref`/定位失败，重新快照即可。

## 2. 动作回执（receipt）

click/dblclick/rightclick/hover 等原生动作会返回回执，框架记录在 `step.receipt`：

- `receipt.dialog`：动作触发了原生对话框 → 视为生效；
- `receipt.popups`：动作打开了新页签 → 视为生效；
- 其余情况才走 DOM 变更/URL/目标状态探针。

因此「点击实际生效却报 `ACTION_NO_EFFECT`」会显著减少。

## 3. 多标签与用户页

```json
{ "action":"tabs" }
{ "action":"adopt", "active": true }
{ "action":"switchPage", "active": true }
{ "action":"switchPage", "url": "bpm-test" }
{ "action":"release", "label": "p2" }
```

- `tabs` 返回 `label/active/openedBy/title/url/managed`；
- `adopt` 接管未管理标签（用户新开、popup）；
- `release` 把用户/未知来源标签交还用户（不关闭）；agent 创建的标签请用 `closePage` 关闭；
- 会话会记住 activePage，下一批自动切换，无需手工 `switchPage`；
  自动切换失败会降级为「继续在当前页执行」并记录 `autoSwitch`（保留历史），报告中显式提示。

## 4. 认证 fetch

```json
{ "action":"fetch", "url":"/api/credit/list", "method":"GET", "expectStatus":200 }
```

- 在页面内执行 `page.fetch`，同源 cookie/CORS/service worker 生效；
- 用于测试数据准备/清理、业务证据、身份校验；
- 响应体默认截断 20KB（`maxBodyBytes` 可调），二进制可 `saveAs`。

## 4.1 tabActive 断言

`tabActive` 先读页面内活动 tab（`role="tab"` 且 `aria-selected="true"`，或 `.is-active`）的文本；
页面没有这种 tab 组件时回退到当前浏览器标签标题 `page.title()`。

## 5. 证据时间线

- 业务断言（`businessMessage`/`noBusinessError`）失败时，自动附带最近相关接口响应；
- `responseBody` 断言可精确比对接口返回；
- 失败步骤自动采集 snapshot/console/network/interactive/截图。

## 6. 快照

```json
{ "action":"snapshot" }
{ "action":"snapshot", "scope":"full_page" }
{ "action":"snapshot", "scope":"only_within_viewport" }
{ "action":"snapshot", "scope":"subtree", "root":"@12" }
```

- 默认视口快照；折叠区内容可能被省略，用 `full_page`（ego 不接受 `scope:"viewport"`，仅接受 `full_page|only_within_viewport|subtree`）；
- iframe/大区块用 `subtree` + 父节点 ref；
- 原始 CDP 会使 ref 失效，之后重新快照。
