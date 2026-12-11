# ego-browser 协议坑与规避

以下均为本机 ego lite 0.6.4.33 实测结论。框架已内置规避，**手写探查脚本时也需注意**。

## 1. stdin 脚本默认按 CJS 解析

顶层 `await` 直接报错：

```
SyntaxError: await is only valid in async functions and the top level bodies of modules
```

**规避**（二选一）：
- 脚本含任意 `import` 语句（触发 ESM 检测）；
- 整体包在 `async IIFE` 里。

```bash
# ✅
ego-browser nodejs <<'EOF'
(async () => {
  const t = await taskSpace("x");
  // ...
})();
EOF
```

## 2. 所有输出走 stderr

`console.log` / `process.stdout.write` 都落到 **stderr**，stdout 为空。
**规避**：结果写文件，日志读 stderr。

```js
const fs = await import('node:fs/promises');
await fs.writeFile('C:/abs/result.json', JSON.stringify(data), 'utf8');
```

## 3. shell 环境变量不转发

`process.env.FOO` 在脚本里为 `undefined`。
**规避**：参数写进临时 JSON 文件，脚本按绝对路径读。

## 4. `--sdk-path` 会替换官方 SDK

加载自定义 SDK 后，`page.snapshot()` 等高级 API 消失（只剩原生绑定）。
**规避**：不要用 `--sdk-path` 注入框架代码；用 `import('file:///abs/path/module.mjs')`。

## 5. `--session` 的顶层变量名冲突

同一 session 第二次调用若重复声明 `const lib`，报 `Identifier 'lib' has already been declared`。
**规避**：不用 `--session`；跨轮次用 **Space 名称重新附着**（新进程 `taskSpace(name)` 取回同一 Space）。

## 6. Space 不隔离 cookie

同一 profile 下所有 Space 共享 cookie jar。
**规避**：测试间需要隔离时，用独立 profile 或 `Storage.clearDataForOrigin`（只清目标 origin）。

## 7. 原生禁止读取 cookie

`Network.getAllCookies` / `Network.getCookies` / `Storage.getCookies` 均返回 `Reading cookies is not allowed`。
**规避**：只读 `document.cookie`（非 httpOnly）+ `DOMStorage`（localStorage）；httpOnly 需人机接管或外部工具。

## 8. `@ref` 跨文档失效

snapshot 的 `@2` 绑定 document/backendNode，导航或重渲染后报 `Stale ref`。
**规避**：ref 只用于同一文档内的下一步；跨步骤用 `loc=` 或框架的定位族。

## 9. vxe 表格的固定列会复制 DOM

同一 `rowid` 有两份 `<tr>`，只有固定列副本含 radio/checkbox；且 radio **不响应 DOM click**。
**规避**：按 `rowid` 找副本，取可见 radio 的坐标用 `page.mouse.click`（框架的 `row` 定位 + 交互升级已处理）。

## 10. 截图需要窗口可见

ego 窗口从未显示时，`Page.captureScreenshot` 会挂起 15s（issue #620）。
**规避**：保持 ego 窗口可见；框架已做「重试 → 降级为快照 + 标记」。

## 11. 页面未声明 charset 时中文乱码

不是 ego 缺陷，是页面缺少 `<meta charset="utf-8">`。
**规避**：测试页补 charset；对真实系统无影响。
