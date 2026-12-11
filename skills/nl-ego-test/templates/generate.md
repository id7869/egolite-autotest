# 生成 StepIR 模板

> 用法：把 plan 模板的表格行转成 StepIR JSON，先 `validate` 再 `session-steps`。

## 输出示例

```json
{
  "steps": [
    { "id": "s1", "nlLine": 1, "intent": "打开中台系统…完成登录", "action": "goto", "url": "https://..." },
    { "id": "s2", "nlLine": 1, "action": "fill", "target": { "by": "placeholder", "text": "请输入企业ID/业务单元ID" }, "value": "10000001" },
    { "id": "s3", "nlLine": 1, "action": "fill", "target": { "by": "placeholder", "text": "请输入账号" }, "value": "10000002" },
    { "id": "s4", "nlLine": 1, "action": "fill", "target": { "by": "placeholder", "text": "请输入密码" }, "value": "{{密码}}" },
    { "id": "s5", "nlLine": 1, "action": "click", "target": { "by": "role", "role": "button", "name": "登录" }, "verify": { "kind": "url", "text": "/wel/index" } },
    { "id": "s6", "nlLine": 2, "action": "assert", "assert": { "kind": "url", "expected": "/wel/index" } }
  ]
}
```

## 规则

1. 每个 step 必须有唯一 `id` 和合法 `action`（见 `step-ir.md`）；
2. `target` 用多候选时写成 `{ "candidates": [ ... ] }`，按稳定性排序；
3. 交互类动作建议加 `verify`（效果校验），失败时框架自动升级交互（R0→R3）；
4. 断言用 `action: "assert"`，不要自造 sleep；
5. 软断言：`"soft": true`（失败不中断）；
6. 变量写成 `{{列名}}`，由数据集逐行替换；附件写成 `{{附件:文件名}}`。
