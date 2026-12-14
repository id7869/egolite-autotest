/**
 * 发布/跨环境契约测试：不依赖 ego，验证干净克隆后可复现。
 *
 * - 夹具站点：零依赖、跨平台、路径穿越防护、正确 MIME；
 * - 文档一致性检查：CRLF 检出（Windows core.autocrlf=true 的默认结果）不得误报；
 * - 仓库发布契约：.gitattributes 强制 LF、CI 门禁覆盖文档一致性；
 * - 夹具不依赖 Python。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFixtureSite } from '../scripts/lib/fixture-site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SITE = path.join(ROOT, 'tests', 'fixtures', 'site');

test('夹具站点：提供 HTML/CSV 且 MIME 与禁缓存正确', async () => {
  const site = await startFixtureSite({ root: SITE, port: 0 });
  try {
    const html = await fetch(`${site.url}/app.html?nlrun=1`);
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.equal(html.headers.get('cache-control'), 'no-store');
    assert.match(await html.text(), /通用能力验证站/);

    const csv = await fetch(`${site.url}/data/customers.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);

    const missing = await fetch(`${site.url}/nope.html`);
    assert.equal(missing.status, 404);
  } finally {
    await site.close();
  }
});

test('夹具站点：路径穿越被拒绝，HEAD 不返回正文', async () => {
  const site = await startFixtureSite({ root: SITE, port: 0 });
  try {
    const escape = await fetch(`${site.url}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(escape.status), `路径穿越应被拒绝，实际 ${escape.status}`);
    const head = await fetch(`${site.url}/app.html`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  } finally {
    await site.close();
  }
});

test('step-ir 一致性：CRLF 检出不得误报（Windows autocrlf 场景）', () => {
  const target = fs.readFileSync(
    path.join(ROOT, 'skills', 'nl-ego-test', 'references', 'step-ir.md'),
    'utf8',
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-step-ir-crlf-'));
  const file = path.join(dir, 'step-ir.md');
  try {
    fs.writeFileSync(file, target.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n'), 'utf8');
    const env = { ...process.env, NL_STEP_IR_FILE: file };
    const check = spawnSync(process.execPath, ['scripts/gen-skill-reference.mjs', '--check'], {
      cwd: ROOT, env, encoding: 'utf8',
    });
    assert.equal(check.status, 0, `${check.stdout}${check.stderr}`);
    assert.match(check.stdout, /一致/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('step-ir 一致性：内容漂移仍必须失败（不因换行归一化而放水）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nl-step-ir-drift-'));
  const file = path.join(dir, 'step-ir.md');
  try {
    fs.writeFileSync(file, '# 漂移内容\n', 'utf8');
    const env = { ...process.env, NL_STEP_IR_FILE: file };
    const check = spawnSync(process.execPath, ['scripts/gen-skill-reference.mjs', '--check'], {
      cwd: ROOT, env, encoding: 'utf8',
    });
    assert.equal(check.status, 1, '内容不一致必须 exit 1');
    assert.match(check.stderr, /不一致/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('发布契约：.gitattributes 存在且强制 LF', () => {
  const attrs = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(attrs, /^\*\s+text=auto\s+eol=lf$/m);
});

test('发布契约：CI 非 ego 门禁覆盖 step-ir 一致性', () => {
  const ciCheck = fs.readFileSync(path.join(ROOT, 'scripts', 'ci-check.mjs'), 'utf8');
  assert.match(ciCheck, /gen-skill-reference\.mjs.*--check/);
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(workflow, /node scripts\/ci-check\.mjs/);
});

test('发布契约：夹具站点不依赖 Python', () => {
  for (const rel of ['scripts/ci-check.mjs', 'scripts/generic-regression.mjs', 'scripts/smoke-e2e.mjs']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /spawn\(\s*['"]python/, `${rel} 不应依赖 python`);
    assert.match(text, /startFixtureSite/, `${rel} 应使用内置夹具站点`);
  }
});
