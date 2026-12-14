# 跨环境 / 发布验收修复记录（2026-12-14）

> 输入：上一轮复测的最终结论——「功能验收 PASS；跨环境/发布验收暂缓」，唯一未闭环项为 Windows 默认 `core.autocrlf=true` 下干净克隆的 `step-ir` 一致性检查误报。
> 本轮目标：把「干净克隆即可复现 CI」变成硬保证，并顺手清掉同类跨环境脆点。

## 1. 主问题：CRLF 检出导致 `--check` 误报

**原因**：仓库无 `.gitattributes`，Windows 默认 `core.autocrlf=true` 会把 `step-ir.md` 检出为 CRLF；生成器输出 LF，`--check` 按字节比较 → exit 1。

**修复（双保险）**：

- 新增 `.gitattributes`：`* text=auto eol=lf`，二进制文件显式标记；从根上保证检出一致。
- `gen-skill-reference.mjs` 的 `--check` 先统一换行再比较；内容漂移仍必须失败（有专项单测守住，不因归一化放水）。

## 2. CI 与本地门禁口径统一

**问题**：GitHub Actions 的 unit job 自己拼命令，未执行 `step-ir --check`；该检查只在本地 `ci-check` 里，CI 实际不校验文档一致性。

**修复**：

- Ubuntu/Windows 的 unit job 改为 `node scripts/ci-check.mjs`，与本地完全同一脚本；
- `ci-check` 补上 CI 已有的能力矩阵 / 用例解析 / 计划校验，本地与 CI 不再两套清单。

## 3. 门禁不再依赖 Python

**问题**：`ci-check.mjs` 与 `generic-regression.mjs` 用 `python -m http.server` 起夹具站点，Ubuntu/Windows runner 与开发机不一定有 Python。

**修复**：

- 新增 `scripts/lib/fixture-site.mjs`：零依赖 Node 静态服务器（MIME、禁缓存、路径穿越防护、HEAD、`closeAllConnections` 优雅关闭）；
- `ci-check` 直接托管站点（子进程通过 `NL_TEST_BASE` 访问）；`generic-regression` / `smoke-e2e` 未指定端口时用系统分配的空闲端口，不再抢 4183。

**过程中修掉一个真实回归**：`ci-check` 原先用 `spawnSync` 跑子进程，会阻塞事件循环，同进程托管的站点无法响应子进程请求，`goto` 20 s 超时、进阶套件 2/2 失败。改为异步 `spawn` 后恢复。

## 4. 冒烟脚本自包含

`smoke-e2e.mjs` 原先要求外部先启动 4183 站点；现在自带站点与随机端口，克隆即可直接运行（5/5 通过）。

## 5. 回归

新增 `tests/release.test.mjs`（7 项，不依赖 ego）：

- 夹具站点 MIME / 禁缓存 / 404 / 路径穿越 / HEAD；
- CRLF 检出不得误报、内容漂移必须失败；
- `.gitattributes` 强制 LF、CI 门禁覆盖 step-ir 一致性、三个脚本不依赖 Python。

## 6. 验证

```
node --test "tests/*.test.mjs"                     → 117 passed / 0 failed
node scripts/ci-check.mjs                          → exit 0
node scripts/ci-check.mjs --with-ego               → exit 0（103 步回归 + 进阶套件 2/2）
node scripts/generic-regression.mjs                → 103 步：102 通过 + 1 预期软失败，0 失败
node scripts/smoke-e2e.mjs                         → 5/5 通过
干净克隆（core.autocrlf=true）+ ci-check           → exit 0（step-ir 一致、117 项）
```

文档同步：`README.md` / `docs/CAPABILITY-MODEL.md` / `docs/GETTING-STARTED.md` / `docs/IMPLEMENTATION-AUDIT.md` 的计数与跨环境说明已更新（单测 117、动作 80、断言 30、错误分类 15）。
