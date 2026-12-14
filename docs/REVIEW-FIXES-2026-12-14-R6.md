# Codex 复测报告修复记录（2026-12-14）

> 输入：Codex 对 `48a777f` 的完整复测报告（10 个历史阻断项 9 个关闭）
> 重点：2 个默认点击效果探针的交互回归 + 6 个契约/一致性问题

## 1. 高风险：点击触发原生 `confirm()` 崩溃

**原因**：点击后默认效果探针继续 `page.evaluate`，此时原生对话框仍打开，ego 抛 `PageDialogOpenedError`，整次运行可能中止，`acceptDialog` 永远执行不到。

**修复**：

- 事件泵新增 `dialog` 桶，收集 `Page.javascriptDialogOpening/Closed`；
- 效果探针把「对话框已打开」视为点击生效，且打开期间不再 evaluate；
- `interact` 捕获到 dialog 类错误时按成功处理并记录 `dialogOpened`；
- 探针 evaluate 的对话框错误也按生效处理（避免误杀）。

## 2. 高风险：`target="_blank"` 点击被误判 `ACTION_NO_EFFECT`

**原因**：探针只看当前页 DOM/URL，新页签打开不会改变当前页。

**修复**：探针记录点击前的页面数，点击后 `task.pages()` 增加即视为生效；`waitForPopup` 随后正常接管新页签。

**回归**：新增 s89–s95（confirm + acceptDialog + 状态断言；`_blank` + waitForPopup + 标题断言）。

## 3. 契约与一致性

| 问题 | 修复 |
|---|---|
| `setCookie` 不传 domain/url 报错 | 未给 `domain`/`url` 时自动使用当前页面 URL；契约补 `url` 可选字段 |
| `setPermission` 分类为 UNKNOWN | `classifyError` 新增 `CAPABILITY_UNAVAILABLE` 分类（共 15 类） |
| CLI `run` 软断言失败仍 exit 0 | `result.data.softFailed` 也置退出码 1 |
| 成功执行后会话 status 仍 `created` | view 新增 `executed` 布尔（status 语义保持兼容） |
| `gen-skill-reference --check` 会重写文件 | 实现真正的 `--check`（不一致 exit 1），并纳入 `ci-check` |
| `s1-verify` 登录失败后仍执行第 2 步 | 任一步未通过即级联阻塞后续步骤 |

**回归**：新增 s96–s98（setCookie 无 domain + cookie 断言）。

## 4. 验证

```
node --test "tests/*.test.mjs"       → 110 passed / 0 failed
node scripts/generic-regression.mjs  → 103 步：102 通过 + 1 预期软失败，0 失败
suite-advanced --concurrency 2       → 2/2 passed
node scripts/ci-check.mjs --with-ego → 全绿（含 step-ir --check）
```

真机探针：

```
click #alertBtn（默认探针）→ acceptDialog → 断言         passed
click #newPageLink（默认探针）→ waitForPopup → 标题断言  passed
setPermission                                            failed [CAPABILITY_UNAVAILABLE]
cli run（soft 断言失败）                                 exit 1
```
