# nl-ego-test

> 以 **ego lite** 为底座的「首次 Web 自动化测试」框架：自然语言用例驱动、业务语义复用、数据集参数化、证据可审计。
> 官方原生能力，不魔改浏览器；回归测试继续使用 [pw-auto-framework](https://github.com/)（本框架不并入、不改动它）。

## 定位

| 阶段 | 目标 | 底座 |
|---|---|---|
| **首次测试**（替代人执行测试） | 把业务意图跑通、留下证据、沉淀可重放计划 | 本框架（ego lite） |
| **回归测试**（稳定复现步骤） | 确定性重放、基线对比、CI | pw-auto-framework（Playwright） |

## 快速开始

```bash
# 1) 启动框架服务（方案 §3.1：Node 独立进程 + HTTP API，仅本机）
node src/cli.mjs serve --port 8788 --root <用例工作区>

# 2) 健康检查
node skills/nl-ego-test/scripts/api.mjs health
node skills/nl-ego-test/scripts/api.mjs meta

# 3) 用例与计划
node src/cli.mjs plan "业务中台/.../资信开户/测试用例/资信开户.md" --json
node src/cli.mjs assets refs <工作区根> 登录中台

# 4) 直接执行 StepIR（CLI，调试用）
node src/cli.mjs validate plan.json
node src/cli.mjs run plan.json --evidence runs/demo/evidence --trace

# 5) 套件（数据驱动 / iframe / 软断言 / 并行）
node src/cli.mjs suite tests/fixtures/suite.json --html report.html --json report.json
node src/cli.mjs suite tests/fixtures/suite-advanced.json --concurrency 2

# 6) 单测与门禁（与 GitHub Actions 执行同一脚本）
node --test "tests/*.test.mjs"
node scripts/ci-check.mjs --with-ego
```

> 跨环境：文本文件统一 LF 检出（`.gitattributes`）；夹具站点由框架内置 Node 服务提供，不依赖 Python。
> Windows 默认 `core.autocrlf=true` 的干净克隆可直接跑通 `node scripts/ci-check.mjs`。

## 架构

```
用例/语义/数据集（目录即层级 L0–L3）
        ↓ 解析 / 语义展开 / 变量注入
框架服务（src/server：会话 · HTTP API · 产物）
        ↓ spawn(ego-browser.exe nodejs)
ego lite（TaskSpace · snapshot · 交互 · CDP · handOff）
```

## 目录

```
src/
├─ core/       框架契约（动作 80 / 断言 30 / StepIR / 数据集 / 套件 / 报告 / 视觉 / 工作区）
├─ parser/     NL 用例与业务语义解析
├─ assets/     资产层级解析 + 引用扫描
├─ server/     HTTP 服务 + 会话管理（方案 §3.1/§7.2）
└─ ego/        执行器（spawn CLI / 运行时执行 / 事件泵 / 定位 / 断言）
skills/nl-ego-test/   Agent skill（HTTP API 驱动）
scripts/              回归、验证与 CI 门禁
tests/                单测（117 项）与夹具
docs/                 方案、能力模型、实现审计、验证记录
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/EGOLITE-FIRST-TEST-FRAMEWORK.md](docs/EGOLITE-FIRST-TEST-FRAMEWORK.md) | 方案（架构、NL 模型、执行模型、补齐清单） |
| [docs/CAPABILITY-MODEL.md](docs/CAPABILITY-MODEL.md) | 动作/断言/定位/机制能力矩阵 |
| [docs/IMPLEMENTATION-AUDIT.md](docs/IMPLEMENTATION-AUDIT.md) | 设计 vs 实现逐条对账 |
| [docs/S1-VERIFICATION.md](docs/S1-VERIFICATION.md) | 真实系统验证记录与已知系统缺陷 |
| [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) | 启动与验证指南 |
| [skills/nl-ego-test/SKILL.md](skills/nl-ego-test/SKILL.md) | Agent 驱动流程与硬边界 |

## 约束

- ego 官方原生能力（不 fork、不 patch）；仅 Windows/macOS 桌面，无 Linux headless。
- HTTP 服务只绑定 `127.0.0.1`、无鉴权，不要暴露公网。
- 凭据不落盘；验证码/2FA 走人机接管（`handoff`），不猜测。