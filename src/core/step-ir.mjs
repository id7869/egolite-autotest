/**
 * StepIR 校验（纯函数，不触浏览器）。
 *
 * 与 src/core/actions.mjs、assertions.mjs 同源：动作/断言词表变化时这里自动跟随。
 */

import { ACTIONS, ACTION_NAMES, ASSERT_ACTION } from './actions.mjs';
import { ASSERTIONS, ASSERTION_KINDS } from './assertions.mjs';

export class StepIrError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'StepIrError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * 校验单个步骤。
 * @param {object} step
 * @returns {{ok: true} | {ok: false, issues: Array<{code,message,path}>}}
 */
export function validateStep(step) {
  const issues = [];
  const push = (code, message, path = '') => issues.push({ code, message, path });

  if (!step || typeof step !== 'object') {
    push('STEP_INVALID', '步骤必须是对象');
    return { ok: false, issues };
  }
  if (!step.id || typeof step.id !== 'string') push('STEP_INVALID', '步骤缺少 id', 'id');
  if (!step.action || typeof step.action !== 'string') {
    push('STEP_INVALID', '步骤缺少 action', 'action');
    return { ok: false, issues };
  }
  if (step.soft !== undefined && typeof step.soft !== 'boolean') {
    push('STEP_INVALID', 'soft 必须是布尔值', 'soft');
  }
  if (step.dependsOn !== undefined && (!Array.isArray(step.dependsOn) || step.dependsOn.some((d) => typeof d !== 'string' || d.length === 0))) {
    push('ACTION_FIELD_INVALID', 'dependsOn 必须是步骤 id 字符串数组', 'dependsOn');
  }
  if (step.expectation !== undefined && typeof step.expectation !== 'string' && typeof step.expectation !== 'number') {
    push('ACTION_FIELD_INVALID', 'expectation 必须是预期文本或索引', 'expectation');
  }
  if (step.expectation !== undefined && step.action !== ASSERT_ACTION) {
    push('ACTION_FIELD_INVALID', 'expectation 只对 assert 步骤生效', 'expectation');
  }
  if (step.target && !isValidTarget(step.target)) {
    push('TARGET_INVALID', 'target 形状不合法（需要 by/ref，或 candidates 数组）', 'target');
  }
  if (step.target) validateTargetFields(step.target, push);
  if (step.targetTo && !isValidTarget(step.targetTo)) {
    push('TARGET_INVALID', 'targetTo 形状不合法', 'targetTo');
  }

  const action = step.action;
  if (action === ASSERT_ACTION) {
    if (!step.assert || typeof step.assert !== 'object') {
      push('ASSERT_INVALID', 'assert 动作缺少 assert 对象', 'assert');
    } else {
      const kind = step.assert.kind;
      if (!kind) push('ASSERT_INVALID', '断言缺少 kind', 'assert.kind');
      else if (!ASSERTION_KINDS.includes(kind)) {
        push('ASSERT_UNKNOWN_KIND', `未知断言 kind：${kind}（可用：${ASSERTION_KINDS.join(', ')}）`, 'assert.kind');
      } else {
        const meta = ASSERTIONS[kind];
        if (meta.target && !step.target) push('ASSERT_TARGET_REQUIRED', `断言 ${kind} 需要 target`, 'target');
        // visual 的「期望」是基线文件，不需要 expected
        if (meta.expected !== undefined && kind !== 'visual' && step.assert.expected === undefined) {
          push('ASSERT_EXPECTED_REQUIRED', `断言 ${kind} 需要 expected`, 'assert.expected');
        }
        if (kind === 'attribute' && !step.assert.name) push('ASSERT_FIELD_REQUIRED', 'attribute 断言需要 name', 'assert.name');
        if (kind === 'css' && !step.assert.property) push('ASSERT_FIELD_REQUIRED', 'css 断言需要 property', 'assert.property');
        if (kind === 'row' && step.assert.column === undefined) {
          push('ASSERT_FIELD_REQUIRED', 'row 断言需要 column', 'assert.column');
        }
        if (kind === 'tableCell' && step.assert.column === undefined) {
          push('ASSERT_FIELD_REQUIRED', 'tableCell 断言需要 column（表头名或列索引）', 'assert.column');
        }
        if (kind === 'rowByKey' && step.assert.rowKey === undefined) {
          push('ASSERT_FIELD_REQUIRED', 'rowByKey 断言需要 rowKey', 'assert.rowKey');
        }
        if ((kind === 'tableCell' || kind === 'rowByKey') && step.assert.rowKey !== undefined
          && (step.assert.rowKey === null || typeof step.assert.rowKey !== 'object' || Array.isArray(step.assert.rowKey))) {
          push('ASSERT_FIELD_INVALID', `${kind}.rowKey 必须是对象（列名→值）`, 'assert.rowKey');
        }
        if (kind === 'predicate' && !step.assert.expression) {
          push('ASSERT_FIELD_REQUIRED', 'predicate 断言需要 expression', 'assert.expression');
        }
        if (kind === 'visual') {
          if (!step.assert.name) push('ASSERT_FIELD_REQUIRED', 'visual 断言需要 name（基线名）', 'assert.name');
          if (step.assert.maxDiffRatio !== undefined && typeof step.assert.maxDiffRatio !== 'number') {
            push('ASSERT_FIELD_INVALID', 'visual.maxDiffRatio 必须是数字', 'assert.maxDiffRatio');
          }
          if (step.assert.threshold !== undefined && typeof step.assert.threshold !== 'number') {
            push('ASSERT_FIELD_INVALID', 'visual.threshold 必须是数字', 'assert.threshold');
          }
        }
      }
    }
    return { ok: issues.length === 0, issues };
  }

  if (!ACTION_NAMES.includes(action)) {
    push('ACTION_UNKNOWN', `未知动作：${action}（可用：${ACTION_NAMES.join(', ')}）`, 'action');
    return { ok: false, issues };
  }

  const meta = ACTIONS[action];
  for (const field of meta.requires ?? []) {
    const value = step[field];
    if (value === undefined || value === null || value === '') {
      push('ACTION_FIELD_REQUIRED', `动作 ${action} 缺少字段：${field}`, field);
    }
  }
  // 字段类型校验（避免 'abc' 当 timeoutMs、负数当时长）
  const NUMBER_FIELDS = ['timeoutMs', 'ms', 'x', 'y', 'deltaX', 'deltaY', 'clickCount', 'delayMs', 'width', 'height', 'deviceScaleFactor', 'maxAttempts', 'retries', 'budget', 'latitude', 'longitude', 'accuracy', 'quality', 'maxWidth', 'maxHeight', 'settleMs'];
  for (const field of NUMBER_FIELDS) {
    const value = step[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || Number.isNaN(value)) {
      push('ACTION_FIELD_INVALID', `${field} 必须是数字`, field);
    } else if ((field === 'timeoutMs' || field === 'ms' || field === 'delayMs' || field === 'settleMs' || field === 'quality') && value < 0) {
      push('ACTION_FIELD_INVALID', `${field} 不能为负数`, field);
    }
  }
  if (step.files !== undefined && (!Array.isArray(step.files) || step.files.length === 0)) {
    push('ACTION_FIELD_INVALID', 'files 必须是非空数组', 'files');
  }
  if (action === 'snapshot' && step.scope !== undefined && !['full_page', 'only_within_viewport', 'subtree'].includes(step.scope)) {
    push('ACTION_FIELD_INVALID', `snapshot.scope 仅支持 full_page / only_within_viewport / subtree（实际 ${step.scope}）`, 'scope');
  }
  if (action === 'snapshot' && step.scope === 'subtree' && !step.root) {
    push('ACTION_FIELD_REQUIRED', 'snapshot.scope=subtree 需要 root（如 "@12"）', 'root');
  }
  return { ok: issues.length === 0, issues };
}

/** 校验 Target v2 新字段的类型（ref/nth/nameContains/hasText/frame） */
function validateTargetFields(target, push, basePath = 'target') {
  if (!target || typeof target !== 'object') return;
  if (Array.isArray(target.candidates)) {
    target.candidates.forEach((c, i) => validateTargetFields(c, push, `${basePath}.candidates[${i}]`));
    return;
  }
  if (target.ref !== undefined && typeof target.ref !== 'string') {
    push('TARGET_INVALID', `${basePath}.ref 必须是字符串`, `${basePath}.ref`);
  }
  if (target.nth !== undefined && (typeof target.nth !== 'number' || !Number.isInteger(target.nth))) {
    push('TARGET_INVALID', `${basePath}.nth 必须是整数`, `${basePath}.nth`);
  }
  if (target.nameContains !== undefined && typeof target.nameContains !== 'boolean') {
    push('TARGET_INVALID', `${basePath}.nameContains 必须是布尔值`, `${basePath}.nameContains`);
  }
  if (target.hasText !== undefined && typeof target.hasText !== 'string') {
    push('TARGET_INVALID', `${basePath}.hasText 必须是字符串`, `${basePath}.hasText`);
  }
  if (target.frame !== undefined && (!target.frame || typeof target.frame !== 'object' || Array.isArray(target.frame))) {
    push('TARGET_INVALID', `${basePath}.frame 必须是对象（name/url/index/selector）`, `${basePath}.frame`);
  }
}

export function isValidTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (Array.isArray(target.candidates)) return target.candidates.every(isValidTarget);
  // ref 是合法的独立定位方式（ego snapshot ref，如 "@21" / "ref=21"）
  if (typeof target.ref === 'string' && target.ref.trim().length > 0) return true;
  return typeof target.by === 'string' && target.by.length > 0;
}

/**
 * 校验整组步骤。
 * - ids：同批 id 集合（重复/依赖引用校验）
 * - knownIds：额外已知 id（跨批次 history），用于依赖引用校验
 */
export function validateSteps(steps, options = {}) {
  if (!Array.isArray(steps)) return { ok: false, issues: [{ code: 'STEPS_INVALID', message: 'steps 必须是数组', path: '' }] };
  const issues = [];
  const ids = new Set();
  steps.forEach((step, index) => {
    if (step?.id) {
      if (ids.has(step.id)) issues.push({ code: 'STEP_ID_DUPLICATE', message: `步骤 id 重复：${step.id}`, path: `steps[${index}].id` });
      ids.add(step.id);
    }
  });
  const known = new Set([...ids, ...(Array.isArray(options.knownIds) ? options.knownIds : [])]);
  steps.forEach((step, index) => {
    const r = validateStep(step);
    if (!r.ok) for (const issue of r.issues) issues.push({ ...issue, path: issue.path ? `steps[${index}].${issue.path}` : `steps[${index}]` });
    // 同批/跨批依赖引用必须存在且不能是自引用（运行期仍会按状态判 blocked）
    for (const dep of Array.isArray(step?.dependsOn) ? step.dependsOn : []) {
      if (dep === step.id) {
        issues.push({ code: 'STEP_DEPENDENCY_INVALID', message: `步骤 ${step.id} 不能依赖自身`, path: `steps[${index}].dependsOn` });
      } else if (!known.has(dep)) {
        issues.push({ code: 'STEP_DEPENDENCY_UNKNOWN', message: `依赖的步骤不存在：${dep}`, path: `steps[${index}].dependsOn` });
      }
    }
  });
  return { ok: issues.length === 0, issues };
}

/** 统计能力覆盖（用于框架自检/文档） */
export function capabilitySummary() {
  const byGroup = {};
  for (const [name, meta] of Object.entries(ACTIONS)) {
    byGroup[meta.group] = byGroup[meta.group] ?? [];
    byGroup[meta.group].push(name);
  }
  return {
    actions: ACTION_NAMES.length,
    assertions: ASSERTION_KINDS.length,
    actionsByGroup: byGroup,
  };
}
