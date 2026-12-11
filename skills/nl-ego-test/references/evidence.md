# 证据解读

失败时框架自动采集证据，写在步骤结果的 `evidence` 字段。

## 字段

| 字段 | 内容 | 用途 |
|---|---|---|
| `url` | 失败时页面地址 | 确认是否跳转到了意外页面 |
| `title` | 页面标题 | 快速判断页面状态 |
| `snapshot` | 语义快照（a11y 树 + ref） | 看页面结构，判断元素是否存在 |
| `interactive` | 可交互元素清单（tag/text/id/name/role，最多 80 个） | 找正确的定位器 |
| `console` | 页面 console 消息 | 看前端报错 |
| `network` | 请求/响应/失败（url/status/mime/ts） | 看接口是否异常 |

## 判读示例

### 定位失败

```json
{
  "error": { "category": "LOCATOR_NOT_FOUND", "message": "全部候选均未命中" },
  "evidence": {
    "interactive": [
      { "tag": "BUTTON", "text": "登 录", "id": null, "role": null },
      { "tag": "INPUT", "text": "", "id": "username", "name": "username" }
    ]
  }
}
```

→ 按钮文本是「登 录」（中间有空格），用例写的是「登录」。改用 `{ "by": "role", "role": "button", "name": "登 录" }` 或 `exact: false`。

### 交互无效

```json
{
  "error": { "category": "ACTION_NO_EFFECT" },
  "escalation": [
    { "round": "R0", "result": "no-effect" },
    { "round": "R1", "result": "no-effect" }
  ]
}
```

→ DOM 与鼠标点击都无效。加 `verify` 让框架继续升级到 R2/R3，或改 `press Enter`。

### 业务拦截

```json
{ "error": { "category": "BUSINESS_RULE", "message": "该客户有临时、待审批或审批不通过的单据，不允许新增" } }
```

→ 不是技术缺陷，是业务规则。换客户数据。

### 网络异常

```json
{ "evidence": { "network": [ { "type": "response", "url": "https://x/api/order", "status": 502 } ] } }
```

→ 后端/网关异常，不是用例问题。

## 降级说明

`degraded` 字段表示某能力降级：

```json
{ "degraded": { "kind": "screenshot", "reason": "captureScreenshot 超时", "fallback": "snapshot", "hint": "保持 ego 窗口可见" } }
```

此时该步骤**不算失败**，但判据从截图变成了快照，报告需注明。
