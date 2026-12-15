# 人机接管规范

首次测试与回归的关键差异之一：**允许人介入**。但必须可审计、不伪造。

## 何时接管

| 场景 | 是否接管 | 说明 |
|---|---|---|
| 图片/短信验证码 | ✅ | 截图给用户，或用户直接在浏览器输入 |
| 扫码登录 / SSO 二次确认 | ✅ | 用户操作后 Agent 继续 |
| 2FA / 动态口令 | ✅ | 不得猜测 |
| 权限弹窗（摄像头/麦克风/定位） | 优先 `setPermission` 预授权；无法预授权时接管 | |
| 业务审批（需人工判断） | ✅ | 如 BPM 审批 |
| 普通登录（有凭据） | ❌ | 直接填表，不接管 |

## StepIR 写法

```json
{ "id": "s9", "action": "handoff", "reason": "captcha", "timeoutMs": 300000 }
```

执行到此步骤会：
1. 调用 `task.handOff()`，把控制权交给用户；
2. 该步骤标记 `handoff`，后续步骤若继续执行会被 ego 拒绝（`EGO_TASK_SPACE_USER_IN_CONTROL`）；
3. 结果返回，Agent 应**停下来告诉用户要做什么**。

## 恢复

用户确认后，通过框架 API 收回控制权（内部调用 ego 原生 `takeOverTaskSpace`）：

```bash
node skills/nl-ego-test/scripts/api.mjs session-takeover sess_xxx
# 之后继续提交步骤；takeover 会自动重附着原 Space
```

若服务重启过，先 `session-resume sess_xxx` 再继续；`takeover` 同样可续跑。

## 纪律

- **不得猜测验证码**，不得用 OCR 自动识别后静默填入（除非用户明确要求并接受风险）。
- **不得伪造通过**：接管期间用户做了操作，结果要标注「人工参与」。
- **凭据不落日志**：接管截图若含敏感信息，不入库或需脱敏。
- **超时处理**：超时标 `needs_human` 并停止，不重试绕过。
