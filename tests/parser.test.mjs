import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseNlCase, extractParams, extractVariables } from '../src/parser/nl-case.mjs';
import { parseSemantic, expandSemantic } from '../src/parser/semantic.mjs';
import { resolveAsset, listAssets, inferLevelDirs, parseLevelPrefix, AssetError } from '../src/assets/resolver.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUITE = path.join(HERE, 'fixtures', 'suite');
const DEMO = path.join(SUITE, '业务中台', '资信中心', '资信开户', '测试用例', 'demo.md');
const REAL_CASE = 'examples/资信开户/测试用例/资信开户.md';

test('解析 demo 用例：步骤/预期/参数', () => {
  const parsed = parseNlCase(fs.readFileSync(DEMO, 'utf8'));
  assert.equal(parsed.name, 'demo');
  assert.equal(parsed.baseUrl, 'https://demo.example.com');
  assert.equal(parsed.steps.length, 3);
  assert.equal(parsed.expectations.length, 1);
  // 第 1 步是语义调用（无【】参数），第 3 步也无参数
  assert.deepEqual(parsed.steps[0].params, []);
  assert.deepEqual(parsed.steps[0].variables, ['登录中台', '密码']);
  // 语义展开后参数会进入正文（由 cli plan 验证）
});

test('解析真实资信开户用例（若存在）', { skip: !fs.existsSync(REAL_CASE) }, () => {
  const parsed = parseNlCase(fs.readFileSync(REAL_CASE, 'utf8'));
  assert.equal(parsed.name, '资信开户');
  assert.equal(parsed.steps.length, 15);
  assert.equal(parsed.expectations.length, 2);
  assert.equal(parsed.steps[0].no, 1);
  assert.equal(parsed.steps[14].no, 15);
  // 第 9 步（BPM 登录）含验证码相关文本；凭据若写成 {{变量}} 会被提取为不含花括号的名称
  assert.ok(parsed.steps[8].text.includes('BPM'));
  assert.ok(parsed.steps[8].text.includes('验证码'));
  assert.ok(!parsed.steps[8].variables.some((v) => v.includes('{')));
});

test('一级标题不打断元信息段', () => {
  const parsed = parseNlCase('# 标题\n- 用例名称：x\n## 操作步骤\n1. 一步\n');
  assert.equal(parsed.name, 'x');
  assert.equal(parsed.steps.length, 1);
});

test('参数与变量提取', () => {
  assert.deepEqual(extractParams('客户【A】额度【100】'), ['A', '100']);
  assert.deepEqual(extractVariables('密码{{pwd}} 和 {{ user }}'), ['pwd', 'user']);
});

test('语义解析与展开', () => {
  const text = fs.readFileSync(path.join(SUITE, '业务语义', '登录中台.semantic.md'), 'utf8');
  const semantic = parseSemantic(text);
  assert.equal(semantic.name, '登录中台');
  assert.deepEqual(semantic.params.map((p) => p.name), ['企业id', '账号', '密码']);
  const lines = expandSemantic(semantic, { 企业id: '1', 账号: '2', 密码: '3' });
  assert.equal(lines.length, 1);
  assert.ok(lines[0].text.includes('企业id【1】'));
  assert.ok(lines[0].text.includes('密码【3】'));
  assert.ok(!lines[0].text.includes('{{'));
});

test('语义缺必填参数报错', () => {
  const semantic = parseSemantic(fs.readFileSync(path.join(SUITE, '业务语义', '登录中台.semantic.md'), 'utf8'));
  assert.throws(() => expandSemantic(semantic, { 企业id: '1' }), (e) => e.code === 'SEMANTIC_PARAM_MISSING');
});

test('语义未声明参数报错', () => {
  const semantic = parseSemantic(fs.readFileSync(path.join(SUITE, '业务语义', '登录中台.semantic.md'), 'utf8'));
  assert.throws(
    () => expandSemantic(semantic, { 企业id: '1', 账号: '2', 密码: '3', 多余: 'x' }),
    (e) => e.code === 'SEMANTIC_PARAM_UNKNOWN',
  );
});

test('语义 front-matter 未知字段报错', () => {
  const bad = '---\nname: x\nunknown: 1\n---\n步骤\n';
  assert.throws(() => parseSemantic(bad), (e) => e.code === 'SEMANTIC_INVALID');
});

test('层级推断：测试用例目录的父目录为用例级', () => {
  const dirs = inferLevelDirs(DEMO);
  assert.equal(dirs[0].level.id, 'case');
  assert.equal(path.basename(dirs[0].dir), '资信开户');
  assert.equal(dirs[1].level.id, 'center');
  assert.equal(path.basename(dirs[1].dir), '资信中心');
});

test('层级前缀解析', () => {
  assert.deepEqual(parseLevelPrefix('@公共:登录中台'), { levelId: 'public', name: '登录中台' });
  assert.deepEqual(parseLevelPrefix('登录中台'), { levelId: null, name: '登录中台' });
  assert.throws(() => parseLevelPrefix('@火星:x'), (e) => e.code === 'ASSET_LEVEL_UNKNOWN');
});

test('资产解析：公共级命中', () => {
  const r = resolveAsset({ caseFilePath: DEMO, kind: 'semantics', ref: '登录中台' });
  assert.equal(r.level.id, 'public');
  assert.ok(r.path.endsWith(path.join('业务语义', '登录中台.semantic.md')));
});

test('资产解析：用例级覆盖中心级同名', () => {
  const r = resolveAsset({ caseFilePath: DEMO, kind: 'semantics', ref: '选择客户' });
  assert.equal(r.level.id, 'case');
  assert.ok(r.path.includes(path.join('资信开户', '业务语义')));
  assert.equal(r.shadowed.length, 1);
  assert.equal(r.shadowed[0].level, 'center');
});

test('资产解析：显式层级', () => {
  const r = resolveAsset({ caseFilePath: DEMO, kind: 'semantics', ref: '@中心:选择客户' });
  assert.equal(r.level.id, 'center');
});

test('资产解析：未命中报错', () => {
  assert.throws(
    () => resolveAsset({ caseFilePath: DEMO, kind: 'semantics', ref: '不存在' }),
    (e) => e.code === 'ASSET_NOT_FOUND',
  );
});

test('资产清单按层级列出', () => {
  const levels = listAssets(DEMO);
  const pub = levels.find((l) => l.level.id === 'public');
  assert.ok(pub.semantics.includes('登录中台.semantic.md'));
});

test('同层重名报 ASSET_AMBIGUOUS', () => {
  const dir = path.join(HERE, 'fixtures', 'ambiguous');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, '业务语义'), { recursive: true });
  fs.writeFileSync(path.join(dir, '业务语义', 'dup.md'), '---\nname: dup\n---\nx\n');
  fs.writeFileSync(path.join(dir, '业务语义', 'dup.semantic.md'), '---\nname: dup\n---\nx\n');
  fs.writeFileSync(path.join(dir, 'case.md'), '# t\n## 操作步骤\n1. x\n');
  try {
    assert.throws(
      () => resolveAsset({ caseFilePath: path.join(dir, 'case.md'), kind: 'semantics', ref: 'dup' }),
      (e) => e instanceof AssetError && e.code === 'ASSET_AMBIGUOUS',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
