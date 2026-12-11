# 规划模板（用例 → 步骤清单）

> 用法：读取 `GET /api/cases/{id}` 返回的 NL 计划，逐行填写「页面事实 / 动作 / 目标 / 期望」，产出给 generate 模板使用。

## 输入

- 用例：`{{name}}`（`{{caseId}}`）
- 被测地址：`{{baseUrl}}`
- 计划行：

```
{{planLines}}
```

## 输出格式

| NL 行 | 意图 | 页面事实（来自 snapshot） | 动作 | 目标 | 期望/断言 |
|---|---|---|---|---|---|
| 1 | 打开中台系统…完成登录 | 登录页：企业ID/账号/密码输入框 + 登录按钮 | goto → fill ×3 → click | placeholder/role | URL 进入 /wel/index |
| 2 | 菜单输入"资信开户申请" | 顶部菜单搜索框 | fill → click 结果项 | placeholder + text | URL 含 firstCreditOpenApply |

## 规则

- 页面事实只来自 `GET /api/sessions/{id}/snapshot`，不猜测；
- 每行必须映射到至少一个 StepIR 动作；无法映射时标注原因（例如需要人工判断）；
- 定位优先 role+name → label/placeholder/testid → text → css；
- 断言必须可机器判定（text/value/url/title/count/row/visible…），不要写"看起来正常"。
