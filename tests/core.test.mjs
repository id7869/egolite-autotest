import test from 'node:test';
import assert from 'node:assert/strict';

import { ACTIONS, ACTION_NAMES, ACTION_GROUPS } from '../src/core/actions.mjs';
import { ASSERTIONS, ASSERTION_KINDS, compareAssertion } from '../src/core/assertions.mjs';
import { validateStep, validateSteps, isValidTarget, capabilitySummary } from '../src/core/step-ir.mjs';

test('动作词表：数量与分组完整', () => {
  assert.ok(ACTION_NAMES.length >= 60, `动作数应 ≥60，实际 ${ACTION_NAMES.length}`);
  for (const name of ACTION_NAMES) {
    const meta = ACTIONS[name];
    assert.ok(meta.group, `${name} 缺少 group`);
    assert.ok(ACTION_GROUPS[meta.group], `${name} 的 group ${meta.group} 未登记`);
    assert.ok(meta.ego, `${name} 缺少 ego 承载说明`);
  }
});

test('断言词表：数量与元数据完整', () => {
  assert.ok(ASSERTION_KINDS.length >= 25, `断言数应 ≥25，实际 ${ASSERTION_KINDS.length}`);
  for (const kind of ASSERTION_KINDS) {
    const meta = ASSERTIONS[kind];
    assert.ok(meta.group, `${kind} 缺少 group`);
    assert.ok(meta.compare, `${kind} 缺少 compare`);
  }
});

test('StepIR：合法步骤通过', () => {
  assert.equal(validateStep({ id: 's1', action: 'goto', url: 'https://x' }).ok, true);
  assert.equal(
    validateStep({ id: 's2', action: 'click', target: { by: 'role', role: 'button', name: '查询' } }).ok,
    true,
  );
  assert.equal(
    validateStep({ id: 's3', action: 'assert', target: { by: 'css', selector: 'h1' }, assert: { kind: 'text', expected: 'x' } }).ok,
    true,
  );
});

test('StepIR：缺字段报错', () => {
  const r = validateStep({ id: 's1', action: 'goto' });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.code === 'ACTION_FIELD_REQUIRED' && i.path === 'url'));
});

test('StepIR：未知动作报错', () => {
  const r = validateStep({ id: 's1', action: 'teleport' });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.code === 'ACTION_UNKNOWN'));
});

test('StepIR：未知断言报错', () => {
  const r = validateStep({ id: 's1', action: 'assert', assert: { kind: 'looksGood', expected: true } });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.code === 'ASSERT_UNKNOWN_KIND'));
});

test('StepIR：断言必填字段', () => {
  const noTarget = validateStep({ id: 's1', action: 'assert', assert: { kind: 'text', expected: 'x' } });
  assert.ok(noTarget.issues.some((i) => i.code === 'ASSERT_TARGET_REQUIRED'));

  const noExpected = validateStep({ id: 's1', action: 'assert', target: { by: 'css', selector: 'h1' }, assert: { kind: 'text' } });
  assert.ok(noExpected.issues.some((i) => i.code === 'ASSERT_EXPECTED_REQUIRED'));

  const attrNoName = validateStep({ id: 's1', action: 'assert', target: { by: 'css', selector: 'a' }, assert: { kind: 'attribute', expected: 'x' } });
  assert.ok(attrNoName.issues.some((i) => i.code === 'ASSERT_FIELD_REQUIRED' && i.path === 'assert.name'));

  const rowNoColumn = validateStep({ id: 's1', action: 'assert', target: { by: 'row', key: 'x' }, assert: { kind: 'row', expected: 'y' } });
  assert.ok(rowNoColumn.issues.some((i) => i.code === 'ASSERT_FIELD_REQUIRED' && i.path === 'assert.column'));
});

test('StepIR：多候选定位合法', () => {
  const target = {
    candidates: [
      { by: 'role', role: 'button', name: '提交' },
      { by: 'css', selector: '#submit' },
    ],
  };
  assert.equal(isValidTarget(target), true);
  assert.equal(isValidTarget({ candidates: [{ nope: true }] }), false);
});

test('StepIR：整组校验与 id 去重', () => {
  const r = validateSteps([
    { id: 's1', action: 'goto', url: 'https://x' },
    { id: 's1', action: 'reload' },
  ]);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.code === 'STEP_ID_DUPLICATE'));
});

test('断言比较器：equals/contains/pattern', () => {
  assert.equal(compareAssertion('text', 'hello world', 'hello').ok, true);
  assert.equal(compareAssertion('exactText', 'hello world', 'hello').ok, false);
  assert.equal(compareAssertion('value', 'abc', 'abc').ok, true);
  assert.equal(compareAssertion('count', '3', 3).ok, true);
  assert.equal(compareAssertion('visible', true, true).ok, true);
  assert.equal(compareAssertion('requestMade', 'http://x/api/order', '/api/order').ok, true);
  assert.equal(compareAssertion('url', 'https://x/a/b', '/a/b').ok, true);
});

test('能力矩阵统计', () => {
  const summary = capabilitySummary();
  assert.ok(summary.actions >= 60);
  assert.ok(summary.assertions >= 25);
  assert.ok(Object.keys(summary.actionsByGroup).length >= 8);
});

test('StepIR 类型与范围校验', () => {
  assert.equal(validateStep({ id: 's', action: 'goto', url: 'x', timeoutMs: 'abc' }).ok, false);
  assert.equal(validateStep({ id: 's', action: 'waitForTimeout', ms: -1 }).ok, false);
  assert.equal(validateStep({ id: 's', action: 'goto', url: 'x', retries: 1.5 }).ok, true);
  assert.equal(validateStep({ id: 's', action: 'assert', target: {}, assert: { kind: 'text', expected: 'x' } }).ok, false);
  assert.equal(validateStep({ id: 's', action: 'assert', target: { by: '' }, assert: { kind: 'text', expected: 'x' } }).ok, false);
  assert.equal(validateStep({ id: 's', action: 'assert', assert: { kind: 'visual', name: 'x', maxDiffRatio: 'y' } }).ok, false);
});
