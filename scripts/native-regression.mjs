#!/usr/bin/env node
/**
 * 原生能力回归（需要本机 ego lite）：
 *   表格 DSL / shadow root 定位与断言 / 点击回执与效果 / 认证 fetch /
 *   凭据注入与产物脱敏 / dependsOn blocked（含跨批次）。
 *
 * 运行：node scripts/native-regression.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeSteps } from '../src/ego/execute.mjs';
import { SessionManager } from '../src/server/sessions.mjs';
import { resolveEgoBrowser } from '../src/ego/session.mjs';
import { startFixtureSite } from './lib/fixture-site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SITE = path.join(ROOT, 'tests', 'fixtures', 'site');

if (!resolveEgoBrowser()) {
  console.log('… 跳过原生能力回归（未找到 ego-browser）');
  process.exit(0);
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✔' : '✖'} ${name}${detail ? `：${detail}` : ''}`);
}

const site = await startFixtureSite({ root: SITE, port: 0 });
const base = site.url;
const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-native-evidence-'));
const spaceName = `nl-native-reg-${Date.now()}`;
const SAVE_AS = path.join(os.tmpdir(), `nl-native-fetch-${Date.now()}.csv`);
const DOWNLOAD_AS = path.join(os.tmpdir(), `nl-native-download-${Date.now()}.txt`);
const SECRET = "s3cr3t-value-123";
let runResult = null;
let batch2 = null;

try {
  const steps = [
    { id: 'n1', action: 'goto', url: `${base}/native.html`, timeoutMs: 30000 },
    { id: 'n1b', action: 'assert', assert: { kind: 'tabActive', expected: '原生能力验证' } },
    // 表格 DSL：按表头精确列 + 行键；重复 rowid 去重；不含表头行
    { id: 'n2', action: 'assert', target: { by: 'css', selector: '#t' }, assert: { kind: 'tableCell', column: '金额', rowKey: { 含税金额: '100', 客户: '甲公司' }, expected: '200' } },
    { id: 'n3', action: 'assert', target: { by: 'css', selector: '#t' }, assert: { kind: 'tableCell', column: '金额', expected: '200' } },
    { id: 'n4', action: 'assert', target: { by: 'css', selector: '#t' }, assert: { kind: 'rowByKey', rowKey: { 含税金额: '100', 客户: '乙公司' }, expected: '2000' } },
    // 多 table（vxe 固定列）：按目标列选择包含该表头的 table
    { id: 'n4b', action: 'assert', target: { by: 'css', selector: '#grid' }, assert: { kind: 'tableCell', column: '金额', rowKey: { 客户: '甲公司' }, expected: '200' } },
    // shadow root：mark 能找到，断言 FIND_SOURCE 能读到
    { id: 'n5', action: 'assert', target: { by: 'role', role: 'button', name: '影子按钮' }, assert: { kind: 'text', expected: '影子按钮' } },
    { id: 'n6', action: 'click', target: { by: 'role', role: 'button', name: '影子按钮' } },
    { id: 'n7', action: 'waitForTimeout', ms: 300 },
    { id: 'n8', action: 'assert', target: { by: 'css', selector: '#shadowText' }, assert: { kind: 'text', expected: '影子已点击' } },
    // shadow DOM 表单控件：check/fill 的校验路径也必须穿透 shadow root
    { id: 'n8a', action: 'check', target: { by: 'label', text: '影子勾选' } },
    { id: 'n8b', action: 'fill', target: { by: 'label', text: '影子输入' }, value: 'shadow-value' },
    { id: 'n8c', action: 'assert', target: { by: 'label', text: '影子输入' }, assert: { kind: 'value', expected: 'shadow-value' } },
    // 认证 fetch（同源静态 JSON/CSV）
    { id: 'n9', action: 'fetch', url: `${base}/data/customers.csv`, expectStatus: 200 },
    { id: 'n9b', action: 'fetch', url: `${base}/data/customers.csv`, saveAs: SAVE_AS, expectStatus: 200 },
    // 凭据注入 + 脱敏
    { id: 'n10', action: 'fill', target: { by: 'label', text: '秘密输入' }, value: '{{secret:PW}}' },
    { id: 'n11', action: 'assert', target: { by: 'css', selector: '#status' }, assert: { kind: 'text', expected: '不存在的文本' }, soft: true },
    { id: 'n11b', action: 'assert', assert: { kind: 'businessMessage', expected: '不存在的业务提示' }, soft: true },
    // 非软失败：触发完整证据采集（用于验证证据文件脱敏；stopOnFailure=false 继续后续步骤）
    { id: 'n11c', action: 'assert', target: { by: 'css', selector: '#status' }, assert: { kind: 'text', expected: '硬失败取证' } },
    // dependsOn 阻塞链
    { id: 'n12', action: 'assert', target: { by: 'css', selector: '#status' }, assert: { kind: 'text', expected: '不存在' }, soft: true },
    { id: 'n13', action: 'reload', dependsOn: ['n12'] },
    { id: 'n14', action: 'reload', dependsOn: ['n13'] },
    // tabs / popup / switchPage(url) / info / closePage
    { id: 'n15', action: 'click', target: { by: 'css', selector: '#newPageLink' }, allowNoEffect: true },
    { id: 'n16', action: 'waitForTimeout', ms: 1200 },
    { id: 'n17', action: 'tabs' },
    { id: 'n18', action: 'switchPage', label: 'popup', url: 'child.html' },
    { id: 'n19', action: 'assert', assert: { kind: 'title', expected: '子页面' } },
    { id: 'n20', action: 'info' },
    { id: 'n21', action: 'closePage', label: 'popup' },
    { id: 'n22', action: 'tabs' },
    // 效果探针：仅 fetch 副作用、无 DOM/URL 变化的点击不得被判生效（扩展注入也不算）
    { id: 'n25', action: 'click', target: { by: 'role', role: 'button', name: '只发请求' } },
    { id: 'n26', action: 'evaluate', expression: '() => ({ pings: window.__pings || 0 })' },
    // R3 键盘兜底：role + keydown-only 控件应通过（探针必须用原始 target）
    { id: 'n27', action: 'click', target: { by: 'role', role: 'button', name: '键盘触发' } },
    { id: 'n28', action: 'evaluate', expression: '() => ({ out: document.getElementById("kbOut")?.textContent })' },
    // 下载：waitForDownload 自带 trigger（先 arm 再点击）
    { id: 'n23', action: 'waitForDownload', trigger: { by: 'css', selector: '#downloadLink' }, saveAs: DOWNLOAD_AS, timeoutMs: 15000 },
    { id: 'n24', action: 'evaluate', expression: '() => ({ pings: window.__pings || 0 })' },
  ];

  runResult = await executeSteps(steps, {
    spaceName,
    finish: false,
    stopOnFailure: false,
    evidenceDir,
    secrets: { PW: SECRET },
  });

  const byId = new Map((runResult.data?.steps ?? []).map((s) => [s.id, s]));
  check('tableCell 精确表头列 + 行键', byId.get('n2')?.status === 'passed', byId.get('n2')?.error?.message ?? '');
  check('tableCell 不含表头行（无 rowKey）', byId.get('n3')?.status === 'passed', byId.get('n3')?.error?.message ?? '');
  check('rowByKey 多列行键', byId.get('n4')?.status === 'passed', byId.get('n4')?.error?.message ?? '');
  check('tableCell 多 table 选择（vxe 固定列）', byId.get('n4b')?.status === 'passed', byId.get('n4b')?.error?.message ?? '');
  check('shadow root 定位+文本断言', byId.get('n5')?.status === 'passed', byId.get('n5')?.error?.message ?? '');
  check('shadow root 点击生效', byId.get('n6')?.status === 'passed' && byId.get('n8')?.status === 'passed', byId.get('n8')?.error?.message ?? '');
  check('shadow root check/fill 校验', byId.get('n8a')?.status === 'passed' && byId.get('n8b')?.status === 'passed' && byId.get('n8c')?.status === 'passed', byId.get('n8a')?.error?.message ?? byId.get('n8b')?.error?.message ?? byId.get('n8c')?.error?.message ?? '');
  check('tabActive 回退页面标题', byId.get('n1b')?.status === 'passed', byId.get('n1b')?.error?.message ?? '');
  check('fetch 同源认证', byId.get('n9')?.status === 'passed' && byId.get('n9')?.fetch?.status === 200, JSON.stringify(byId.get('n9')?.fetch ?? null).slice(0, 120));
  check('fetch saveAs 保留状态码', byId.get('n9b')?.status === 'passed' && byId.get('n9b')?.fetch?.status === 200 && fs.existsSync(SAVE_AS), JSON.stringify(byId.get('n9b')?.fetch ?? null).slice(0, 160));
  check('业务断言失败附带接口证据', Boolean(byId.get('n11b')?.error?.evidence?.network));
  check('软失败按预期失败', byId.get('n11')?.status === 'soft-failed');
  check('硬失败采集证据', byId.get('n11c')?.status === 'failed');
  check('dependsOn 阻塞链（batch 内传递）', byId.get('n13')?.status === 'blocked' && byId.get('n14')?.status === 'blocked', `${byId.get('n13')?.status}/${byId.get('n14')?.status}`);

  // 脱敏：结果与证据文件都不得出现明文
  const resultJson = JSON.stringify(runResult.data ?? {});
  check('结果脱敏（不含明文密钥）', !resultJson.includes(SECRET));
  let leaked = false;
  let evidenceFiles = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        evidenceFiles += 1;
        if (/\.(json|txt|ya?ml|html?)$/i.test(entry.name) && fs.readFileSync(full, 'utf8').includes(SECRET)) leaked = true;
      }
    }
  };
  walk(evidenceDir);
  check('证据文件已生成（非空跑）', evidenceFiles > 0, `${evidenceFiles} 个文件`);
  check('证据文件脱敏（interactive/console/network 等）', !leaked);

  // 跨批次 dependsOn：新批次引用历史失败步骤 → blocked
  batch2 = await executeSteps(
    [
      { id: 'c1', action: 'reload', dependsOn: ['n12'] },
      { id: 'c2', action: 'reload', dependsOn: ['c1'] },
    ],
    { spaceName, finish: true, stopOnFailure: false, history: [{ id: 'n12', status: 'failed' }] },
  );
  const byId2 = new Map((batch2.data?.steps ?? []).map((s) => [s.id, s]));
  check('dependsOn 跨批次阻塞', byId2.get('c1')?.status === 'blocked' && byId2.get('c2')?.status === 'blocked', `${byId2.get('c1')?.status}/${byId2.get('c2')?.status}`);
  check('tabs/popup/switchPage(url)/info', byId.get('n17')?.status === 'passed' && Array.isArray(byId.get('n17')?.tabs) && byId.get('n17').tabs.length > 0 && byId.get('n18')?.status === 'passed' && byId.get('n19')?.status === 'passed' && byId.get('n20')?.info?.url?.includes('child.html'), JSON.stringify(byId.get('n17')?.tabs ?? null).slice(0, 160));
  check('R3 键盘-only 控件可通过', byId.get('n27')?.status === 'passed' && byId.get('n28')?.result?.out === 'kb-fired' && (byId.get('n27')?.escalation ?? []).some((e) => e.round === 'R3' && e.result === 'ok'), JSON.stringify({ escalation: byId.get('n27')?.escalation, out: byId.get('n28')?.result?.out }));
  check('纯 fetch 点击不假绿（ACTION_NO_EFFECT）', byId.get('n25')?.status === 'failed' && byId.get('n25')?.error?.category === 'ACTION_NO_EFFECT' && byId.get('n26')?.result?.pings >= 1, JSON.stringify({ status: byId.get('n25')?.status, cat: byId.get('n25')?.error?.category, pings: byId.get('n26')?.result?.pings }));
  check('waitForDownload trigger 保存文件', byId.get('n23')?.status === 'passed' && fs.existsSync(DOWNLOAD_AS), JSON.stringify(byId.get('n23')?.download ?? byId.get('n23')?.error ?? null));
  check('switchPage label+url 登记 alias，closePage 真正关闭', byId.get('n21')?.status === 'passed' && Array.isArray(byId.get('n22')?.tabs) && !byId.get('n22').tabs.some((t) => String(t.url ?? '').includes('child.html')), JSON.stringify(byId.get('n22')?.tabs ?? null).slice(0, 160));
  // iframe R1 坐标：R1 真实鼠标必须按顶层坐标点击，不能按子文档坐标误点顶层按钮
  const coords = await executeSteps(
    [
      { id: 'r1', action: 'goto', url: `${base}/coords.html` },
      { id: 'r2', action: 'click', target: { by: 'css', selector: '#innerBox' }, timeoutMs: 8000 },
      { id: 'r3', action: 'evaluate', expression: '() => ({ danger: (window.__dangerClicks || []).length, result: document.getElementById("result")?.textContent, inner: (document.getElementById("frame")?.contentWindow?.__inner) || [] })' },
    ],
    { spaceName: `nl-native-coords-${Date.now()}`, finish: true, stopOnFailure: false, timeoutMs: 60000 },
  );
  const coordsSteps = new Map((coords.data?.steps ?? []).map((x) => [x.id, x]));
  const innerClicks = coordsSteps.get('r3')?.result?.inner ?? [];
  const innerHit = innerClicks.some((c) => c.trusted === true && Math.abs(c.x - 60) <= 4 && Math.abs(c.y - 32) <= 4);
  check('iframe 内 R1 不误点顶层元素', coordsSteps.get('r3')?.result?.danger === 0 && coordsSteps.get('r3')?.result?.result !== 'DANGER-CLICKED', JSON.stringify(coordsSteps.get('r3')?.result ?? null));
  check('iframe 内 R1 确实点中目标（trusted 双边断言）', innerHit && (coordsSteps.get('r2')?.escalation ?? []).some((e) => e.round === 'R1'), JSON.stringify({ innerClicks, escalation: coordsSteps.get('r2')?.escalation }));

  // iframe border：R1 坐标必须扣除 border（内容盒换算）
  const borderRun = await executeSteps(
    [
      { id: 'b1', action: 'goto', url: `${base}/coords-border.html` },
      { id: 'b2', action: 'click', target: { by: 'css', selector: '#innerBox' }, timeoutMs: 8000 },
      { id: 'b3', action: 'evaluate', expression: '() => ({ danger: (window.__dangerClicks || []).length, inner: (document.getElementById("frame")?.contentWindow?.__inner) || [] })' },
    ],
    { spaceName: `nl-native-border-${Date.now()}`, finish: true, stopOnFailure: false, timeoutMs: 60000 },
  );
  const borderSteps = new Map((borderRun.data?.steps ?? []).map((x) => [x.id, x]));
  const borderInner = borderSteps.get('b3')?.result?.inner ?? [];
  const borderHit = borderInner.some((c) => c.trusted === true && Math.abs(c.x - 60) <= 5 && Math.abs(c.y - 32) <= 5);
  check('iframe border 下 R1 仍点中目标', borderSteps.get('b3')?.result?.danger === 0 && borderHit && (borderSteps.get('b2')?.escalation ?? []).some((e) => e.round === 'R1'), JSON.stringify({ result: borderSteps.get('b3')?.result ?? null, escalation: borderSteps.get('b2')?.escalation }));

  // 语义定位点击只触发一次（R0 生效后不得再 R1 重复业务动作）
  const onceRun = await executeSteps(
    [
      { id: 'o1', action: 'goto', url: `${base}/app.html` },
      { id: 'o1b', action: 'fill', target: { by: 'label', text: '用户名' }, value: '张三' },
      { id: 'o2', action: 'click', target: { by: 'role', role: 'button', name: '提交' } },
      { id: 'o3', action: 'evaluate', expression: '() => ({ counter: document.getElementById("counter")?.textContent, submitted: window.__appState?.submitted })' },
    ],
    { spaceName: `nl-native-once-${Date.now()}`, finish: true, stopOnFailure: false, timeoutMs: 60000 },
  );
  const onceSteps = new Map((onceRun.data?.steps ?? []).map((x) => [x.id, x]));
  check('语义定位点击只触发一次（无重复 R1）', onceSteps.get('o2')?.status === 'passed' && onceSteps.get('o3')?.result?.counter === '1' && onceSteps.get('o3')?.result?.submitted === 1 && (onceSteps.get('o2')?.escalation ?? []).length === 0, JSON.stringify({ result: onceSteps.get('o3')?.result, escalation: onceSteps.get('o2')?.escalation }));

  // iframe border+transform / border+padding：R1 仍须落在目标且不得点到 iframe 内相邻按钮
  for (const [tag, pageName] of [['scale', 'coords-scale.html'], ['padding', 'coords-pad.html']]) {
    const run = await executeSteps(
      [
        { id: 'x1', action: 'goto', url: `${base}/${pageName}` },
        { id: 'x2', action: 'click', target: { by: 'css', selector: '#innerBox' }, timeoutMs: 8000 },
        { id: 'x3', action: 'evaluate', expression: '() => ({ inner: (document.getElementById("frame")?.contentWindow?.__inner) || [], danger: (document.getElementById("frame")?.contentWindow?.__innerDanger) || 0, escalation: null })' },
      ],
      { spaceName: `nl-native-${tag}-${Date.now()}`, finish: true, stopOnFailure: false, timeoutMs: 60000 },
    );
    const m = new Map((run.data?.steps ?? []).map((x) => [x.id, x]));
    const clicks = m.get('x3')?.result?.inner ?? [];
    const hit = clicks.some((c) => c.trusted === true && Math.abs(c.x - 60) <= 5 && Math.abs(c.y - 32) <= 5);
    check(`iframe ${tag} 下 R1 点中目标且不误点相邻`, hit && m.get('x3')?.result?.danger === 0 && (m.get('x2')?.escalation ?? []).some((e) => e.round === 'R1'), JSON.stringify({ result: m.get('x3')?.result ?? null, escalation: m.get('x2')?.escalation }));
  }

  // 扩展注入噪声（immersive-translate）：刚加载页面上的纯 fetch/键盘-only 点击不得假绿
  const extRun = await executeSteps(
    [
      { id: 'q1', action: 'goto', url: `${base}/extension.html` },
      { id: 'q2', action: 'click', target: { by: 'role', role: 'button', name: 'Only Fetch' } },
      { id: 'q3', action: 'evaluate', expression: '() => ({ pings: window.__pings || 0 })' },
      { id: 'q4', action: 'click', target: { by: 'role', role: 'button', name: 'Keyboard Only' } },
      { id: 'q5', action: 'evaluate', expression: '() => ({ out: document.getElementById("out")?.textContent })' },
    ],
    { spaceName: `nl-native-ext-${Date.now()}`, finish: true, stopOnFailure: false, timeoutMs: 60000 },
  );
  const extSteps = new Map((extRun.data?.steps ?? []).map((x) => [x.id, x]));
  check('扩展注入下纯 fetch 点击不假绿', extSteps.get('q2')?.status === 'failed' && extSteps.get('q2')?.error?.category === 'ACTION_NO_EFFECT' && extSteps.get('q3')?.result?.pings >= 1, JSON.stringify({ status: extSteps.get('q2')?.status, cat: extSteps.get('q2')?.error?.category, pings: extSteps.get('q3')?.result?.pings }));
  check('扩展注入下键盘-only 走 R3 生效', extSteps.get('q4')?.status === 'passed' && extSteps.get('q5')?.result?.out === 'kb-fired' && (extSteps.get('q4')?.escalation ?? []).some((e) => e.round === 'R3' && e.result === 'ok'), JSON.stringify({ escalation: extSteps.get('q4')?.escalation, out: extSteps.get('q5')?.result?.out }));

  // blocked-only（真实执行器）：整批依赖未知 id → blockedCount=1 且 failed=true
  const blockedRun = await executeSteps(
    [{ id: 'bo1', action: 'reload', dependsOn: ['does_not_exist'] }],
    { spaceName: `nl-native-blocked-${Date.now()}`, finish: true, stopOnFailure: false, timeoutMs: 60000 },
  );
  check('blocked-only 判失败', blockedRun.data?.failed === true && blockedRun.data?.blockedCount === 1, `failed=${blockedRun.data?.failed} blocked=${blockedRun.data?.blockedCount}`);

  // claim：finish({keep}) 之后按 guide claim 并 adopt kept tab 继续（站点仍开启）
  const claimSpace = `nl-native-claim-${Date.now()}`;
  const claimUrl = `${base}/native.html`;
  const first = await executeSteps([{ id: 'k1', action: 'goto', url: claimUrl }], { spaceName: claimSpace, finish: true, keepPages: ['p1'], timeoutMs: 60000 });
  check('finish(keep) 成功', first.data?.steps?.[0]?.status === 'passed' && !first.data?.finishError);
  const second = await executeSteps([{ id: 'k2', action: 'goto', url: claimUrl }], { spaceName: claimSpace, resume: true, claim: true, finish: true, timeoutMs: 60000 });
  check('claim 后 adopt kept tab 继续', second.data?.steps?.[0]?.status === 'passed', second.data?.steps?.[0]?.error?.message ?? '');

  // --keep 顶层失败路径：runDir 中的 input.json/result.json 必须已脱敏
  const tmpRoots = os.tmpdir();
  const beforeDirs = new Set(fs.readdirSync(tmpRoots).filter((n) => n.startsWith('nl-ego-run-')));
  let keepLeak = null;
  let keepDir = null;
  try {
    await executeSteps([{ id: 'k0', action: 'fill', target: { by: 'label', text: '密码' }, value: '{{secret:PW}}' }], {
      spaceName: `nl-native-missing-${Date.now()}`,
      resume: true,
      keepRunDir: true,
      secrets: { PW: SECRET },
      timeoutMs: 30000,
    });
    keepLeak = 'expected failure but resolved';
  } catch (error) {
    const created = fs.readdirSync(tmpRoots).filter((n) => n.startsWith('nl-ego-run-') && !beforeDirs.has(n));
    keepDir = created.map((n) => path.join(tmpRoots, n)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ?? null;
    if (keepDir) {
      for (const name of ['input.json', 'result.json']) {
        const f = path.join(keepDir, name);
        if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(SECRET)) keepLeak = `${name} 含明文`;
      }
    } else {
      keepLeak = '未找到 keep runDir';
    }
  } finally {
    if (keepDir) fs.rmSync(keepDir, { recursive: true, force: true });
  }
  check('--keep 顶层失败路径已脱敏', keepLeak === null, keepLeak ?? '');

  // 会话层：finish(keep) → resume（claim）可续跑
  const runsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-native-runs-'));
  try {
    const mgr = new SessionManager({ runner: executeSteps, runsRoot });
    const sess = mgr.create({});
    await mgr.addSteps(sess.id, [{ id: 's1', action: 'goto', url: claimUrl }]);
    await mgr.setKeepPages(sess.id, ['p1']);
    await mgr.finishSession(sess.id);
    const resumed = await mgr.resume(sess.id);
    check('会话 finish(keep)→resume 可用', resumed.status === 'created', JSON.stringify(resumed.error ?? null));
    // 收尾不再保留页面，避免留下 user-owned TaskSpace
    await mgr.setKeepPages(sess.id, []);
    await mgr.finishSession(sess.id).catch(() => undefined);
  } finally {
    fs.rmSync(runsRoot, { recursive: true, force: true });
  }
} catch (error) {
  check('原生能力回归执行', false, String(error?.message ?? error));
} finally {
  await site.close().catch(() => undefined);
  fs.rmSync(evidenceDir, { recursive: true, force: true });
  try { fs.rmSync(SAVE_AS, { force: true }); } catch {}
  try { fs.rmSync(DOWNLOAD_AS, { force: true }); } catch {}
}

const failed = checks.filter((c) => !c.ok).length;
console.log(`\n原生能力回归：${checks.length - failed}/${checks.length} 通过`);
process.exitCode = failed === 0 ? 0 : 1;
