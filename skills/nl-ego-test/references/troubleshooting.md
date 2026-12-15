# 常见故障排查

## 服务起不来 / 端口占用

```
Error: listen EADDRINUSE :::8788
```
换端口：`node src/cli.mjs serve --port 8789`，并同步 `NL_EGO_API`。

## `ego.available=false`

`/api/health` 显示 ego 不可用：未安装 ego lite，或 `EGO_BROWSER_EXE` 未指向 `ego-browser.exe`。

## 续跑时提示 `UNRESOLVED_SECRET`

会话不会持久化密钥值（只保存 `{{secret:NAME}}` 引用）。服务重启后续跑含密钥的批次时，
需要重新提供 `NL_EGO_SECRET_*` / 密钥文件；这是 fail-closed 行为，不是凭据丢失。

## 会话 `waiting_human`

会话里执行到 `handoff` 步骤后，控制权交给用户（Space 在 ego 窗口里）。
用户完成后，用**同一 Space 名称**继续提交步骤即可；框架按 `spaceName` 重新附着。

## 页面「微应用渲染错误」/ 前端模块缺失

`error.category = FRONTEND_MODULE_ERROR` 或 `PAGE_UNHEALTHY`：
- 先用 `reloadUntilHealthy` 重载（应对加载时序）；
- 仍失败且 console 有 `Cannot find module` → **系统缺陷**，报给开发，不要改用例硬凑。

## 截图超时（`VISUAL_CAPTURE_FAILED` / 降级）

ego 窗口从未显示时 `Page.captureScreenshot` 会挂起（ego issue #620）。
保持 ego 窗口可见；框架会重试一次后降级为 DOM 快照并标 `degraded`。

## 附件找不到

`ASSET_NOT_FOUND: 附件不存在：xxx.png`：确认 `数据集/` 目录下有该文件，且套件 `dataset` 指向该目录。

## 套件报 `SUITE_NL_NEEDS_STEPIR`

套件只配置了 `nlCase`（NL 计划）。先让 Agent 把计划落地为 StepIR，再：`promote` 写 plan 文件，套件里用 `plan` 字段引用。

## 网络断言总是失败

确认执行器已开启事件泵（默认开启）。若自定义脚本直接调用 `page.events()`，会与框架抢事件——不要混用。
