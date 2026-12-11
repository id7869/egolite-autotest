#!/usr/bin/env node
/**
 * S1 真实系统验证：资信开户申请前 4 步（登录 → 菜单 → 新增 → 选客户）。
 *
 * 凭据从用例 Markdown 的【】参数读取，不落日志、不写仓库。
 *
 * 运行：node scripts/s1-credit-open.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNlCase } from '../src/parser/nl-case.mjs';
import { runEgoScript } from '../src/ego/session.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASE_FILE = process.env.NL_TEST_CASE ?? 'examples/资信开户/测试用例/资信开户.md';
const CUSTOMER = process.env.NL_TEST_CUSTOMER ?? '示例客户';

function loadCredentials() {
  const parsed = parseNlCase(fs.readFileSync(CASE_FILE, 'utf8'));
  const [enterpriseId, account, password] = parsed.steps[0].params;
  if (!enterpriseId || !account || !password) {
    throw new Error('用例第 1 步缺少【企业id/账号/密码】参数');
  }
  return { baseUrl: parsed.baseUrl, enterpriseId, account, password };
}

const creds = loadCredentials();
const runDir = fs.mkdtempSync(path.join(process.env.TEMP ?? '/tmp', 'nl-ego-s1-'));
const inputPath = path.join(runDir, 'input.json');
const outPath = path.join(runDir, 'result.json');
fs.writeFileSync(inputPath, JSON.stringify({ ...creds, customer: CUSTOMER }), 'utf8');

// 注意：本脚本只用官方 API；所有定位都基于页面真实结构（已探查）
const script = `
(async () => {
  const fs = await import('node:fs/promises');
  const input = JSON.parse(await fs.readFile(${JSON.stringify(inputPath)}, 'utf8'));
  const steps = [];
  const step = (id, name, fn) => steps.push({ id, name, fn });

  const t = await taskSpace("s1-credit-open");
  const p = (await t.pages())[0] ?? t.page("p1");
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

  step('s1', '登录中台', async () => {
    await p.goto(input.baseUrl, { timeout: 30000 });
    await p.waitForTimeout(1200);
    const needLogin = await p.evaluate(() => !!document.querySelector('input[placeholder="请输入账号"]'));
    if (!needLogin) return { skipped: '已登录' };
    await p.fill('loc=css:input[placeholder="请输入企业ID/业务单元ID"]', input.enterpriseId);
    await p.fill('loc=css:input[placeholder="请输入账号"]', input.account);
    await p.fill('loc=css:input[placeholder="请输入密码"]', input.password);
    await p.click('loc=role:button[name="登录"]', { timeout: 5000 });
    await p.waitForTimeout(4000);
    const ok = await p.evaluate(() => location.href.includes('/wel/index'));
    if (!ok) throw new Error('登录后未进入首页：' + (await p.url()));
    return { url: await p.url() };
  });

  step('s2', '打开资信开户申请', async () => {
    await p.fill('loc=css:input[placeholder="菜单名称/拼音/编码/首字母"]', '资信开户申请');
    await p.waitForTimeout(1200);
    const clicked = await p.evaluate(() => {
      const spans = [...document.querySelectorAll('span')].filter(
        (el) => (el.textContent || '').trim() === '资信开户申请',
      );
      if (spans.length === 0) return false;
      spans[0].click();
      return true;
    });
    if (!clicked) throw new Error('菜单搜索结果中没有「资信开户申请」');
    await p.waitForTimeout(2500);
    const url = await p.url();
    if (!url.includes('firstCreditOpenApply')) throw new Error('未进入资信开户申请页：' + url);
    return { url };
  });

  step('s3', '点击新增', async () => {
    const ok = await p.evaluate(() => {
      const btns = [...document.querySelectorAll('button')]
        .filter((b) => (b.innerText || '').trim() === '新增' && b.getBoundingClientRect().width > 0);
      if (!btns.length) return false;
      btns[0].click();
      return true;
    });
    if (!ok) throw new Error('未找到主表「新增」按钮');
    await p.waitForTimeout(1500);
    const inForm = await p.evaluate(() =>
      [...document.querySelectorAll('.el-form-item,.elPlus-form-item')].some(
        (it) => (it.innerText || '').trim().startsWith('客户名称'),
      ),
    );
    if (!inForm) throw new Error('新增后未进入表单');
    return { formVisible: true };
  });

  step('s4', '选择客户', async () => {
    // 打开客户选择弹框
    const opened = await p.evaluate(() => {
      const items = [...document.querySelectorAll('.el-form-item, .elPlus-form-item')];
      const target = items.find((it) => (it.innerText || '').trim().startsWith('客户名称'));
      const btn = target?.querySelector('button.elPlus-button');
      if (!btn) return false;
      btn.click();
      return true;
    });
    if (!opened) throw new Error('客户名称字段没有「...」选择按钮');
    await p.waitForTimeout(2000);

    await p.fill('loc=css:input[placeholder="请输入客户名称"]', input.customer);
    await p.click('loc=role:button[name="查询"]', { timeout: 5000 });
    await p.waitForTimeout(3000);

    // 选中结果行的 radio（vxe 固定列副本，需真实鼠标事件）
    const iconPos = await p.evaluate((name) => {
      const modal = [...document.querySelectorAll('.vxe-modal--wrapper')].find((m) => {
        const r = m.getBoundingClientRect();
        return r.width > 0 && (m.innerText || '').includes('客户选择');
      });
      if (!modal) return null;
      const row = [...modal.querySelectorAll('tr.vxe-body--row')].find((tr) => (tr.innerText || '').includes(name));
      if (!row) return null;
      const rowid = row.getAttribute('rowid');
      for (const copy of [...modal.querySelectorAll('tr[rowid="' + rowid + '"]')]) {
        const icon = copy.querySelector('.vxe-radio--icon');
        if (icon && icon.getBoundingClientRect().width > 0) {
          const r = icon.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        }
      }
      return null;
    }, input.customer);
    if (!iconPos) throw new Error('客户查询结果中没有找到：' + input.customer);
    await p.mouse.click(iconPos.x, iconPos.y, { label: '选择客户' });
    await p.waitForTimeout(800);

    const checked = await p.evaluate(() => {
      const modal = [...document.querySelectorAll('.vxe-modal--wrapper')].find((m) => {
        const r = m.getBoundingClientRect();
        return r.width > 0 && (m.innerText || '').includes('客户选择');
      });
      return modal ? modal.querySelectorAll('.vxe-icon-radio-checked').length : 0;
    });
    if (checked === 0) throw new Error('客户行未被选中');

    const okPos = await p.evaluate(() => {
      const modal = [...document.querySelectorAll('.vxe-modal--wrapper')].find((m) => {
        const r = m.getBoundingClientRect();
        return r.width > 0 && (m.innerText || '').includes('客户选择');
      });
      const btn = [...modal.querySelectorAll('button')].find((b) => (b.innerText || '').replace(/\\s/g, '') === '确定');
      const r = btn.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    });
    await p.mouse.click(okPos.x, okPos.y, { label: '确认选择客户' });
    await p.waitForTimeout(3000);

    // 验证回填 + 业务提示
    const result = await p.evaluate(() => {
      const items = [...document.querySelectorAll('.el-form-item, .elPlus-form-item')];
      const pick = (prefix) => items.find((x) => (x.innerText || '').trim().startsWith(prefix))?.querySelector('input')?.value ?? null;
      const messages = [...document.querySelectorAll('[class*="message"]')]
        .filter((el) => el.getBoundingClientRect().width > 0)
        .map((el) => (el.innerText || '').trim()).filter(Boolean);
      return { customerName: pick('客户名称'), customerCode: pick('客户编码'), messages };
    });
    if (result.messages.length > 0) {
      const err = new Error('业务校验拦截：' + result.messages[0]);
      err.code = 'BUSINESS_RULE';
      throw err;
    }
    if (!result.customerName) throw new Error('客户名称未回填');
    return result;
  });

  const results = [];
  let failed = false;
  for (const s of steps) {
    const t0 = Date.now();
    try {
      const data = await s.fn();
      results.push({ id: s.id, name: s.name, status: 'passed', durationMs: Date.now() - t0, data });
    } catch (error) {
      failed = true;
      results.push({
        id: s.id, name: s.name, status: 'failed', durationMs: Date.now() - t0,
        error: { name: error?.name, code: error?.error_code || error?.code, message: String(error?.message || error) },
      });
      break;
    }
  }

  const summary = {
    spaceId: t.spaceId, url: await p.url().catch(() => null), title: await p.title().catch(() => null),
    steps: results, failed,
  };
  await fs.writeFile(${JSON.stringify(outPath)}, JSON.stringify(summary, null, 2), 'utf8');
  await t.finish({ keep: [] }).catch(() => undefined);
})();
`;

const run = await runEgoScript(script, { timeoutMs: 180_000 });
let result = null;
try {
  result = JSON.parse(fs.readFileSync(outPath, 'utf8'));
} catch {
  result = null;
}
fs.rmSync(runDir, { recursive: true, force: true });

if (!result) {
  console.error('未产出结果文件');
  console.error(run.stderr.slice(-3000));
  process.exit(1);
}
console.log(JSON.stringify(result, null, 2));
if (result.failed) process.exitCode = 1;
