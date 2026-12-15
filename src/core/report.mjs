/**
 * 报告生成（框架通用能力）：JSON + HTML + 控制台摘要。
 *
 * 输入是 runSuite/runTest 的结果结构；与前端无关。
 * 证据图片（失败截图、视觉差异图）以 data URI 内嵌，报告可单文件分发。
 */

import fs from 'node:fs';
import path from 'node:path';

const MAX_EMBED_BYTES = 4 * 1024 * 1024;

function embedImage(filePath) {
  if (!filePath) return null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_EMBED_BYTES) return null;
    const ext = path.extname(filePath).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
  } catch {
    return null;
  }
}

function evidenceImages(evidence) {
  const images = [];
  const shot = evidence?.screenshot?.path ?? evidence?.files?.screenshot;
  const shotUri = embedImage(shot);
  if (shotUri) images.push({ label: '失败截图', uri: shotUri });
  const diffUri = embedImage(evidence?.diffFile ?? evidence?.files?.diff);
  if (diffUri) images.push({ label: '视觉差异图', uri: diffUri });
  return images;
}

/** 证据里的绝对路径脱敏为文件名（报告可单文件分发，不泄露本机目录） */
export function redactEvidenceFiles(evidence) {
  if (!evidence) return evidence;
  const redact = (p) => (typeof p === 'string' ? path.basename(p) : p);
  const files = evidence.files
    ? Object.fromEntries(Object.entries(evidence.files).map(([k, v]) => [k, redact(v)]))
    : undefined;
  return {
    ...evidence,
    ...(files ? { files } : {}),
    screenshot: evidence.screenshot ? { ...evidence.screenshot, ...(evidence.screenshot.path ? { path: redact(evidence.screenshot.path) } : {}) } : evidence.screenshot,
    ...(evidence.diffFile ? { diffFile: redact(evidence.diffFile) } : {}),
  };
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STATUS_STYLE = {
  passed: { color: '#0a7d32', bg: '#e8f6ed', label: '通过' },
  failed: { color: '#b42318', bg: '#fdecea', label: '失败' },
  error: { color: '#8a4b00', bg: '#fff4e5', label: '异常' },
  cancelled: { color: '#555', bg: '#eee', label: '取消' },
  'soft-failed': { color: '#8a4b00', bg: '#fff4e5', label: '软失败' },
  retrying: { color: '#8a4b00', bg: '#fff4e5', label: '重试中' },
  blocked: { color: '#6e40c9', bg: '#f3efff', label: '阻塞' },
  skipped: { color: '#57606a', bg: '#eef1f4', label: '跳过' },
  unverified: { color: '#8a4b00', bg: '#fff4e5', label: '未验证' },
  verified: { color: '#0a7d32', bg: '#e8f6ed', label: '已验证' },
};

/**
 * 汇总会话级产物：预期覆盖率、阻塞步骤、系统缺陷台账。
 * 输入为会话包装后的 result（见 sessions.writeRunArtifacts），可选附加 expectations/defects。
 */
export function summarizeSession(result) {
  const steps = (result.results?.[0]?.rows?.[0]?.steps ?? []);
  const blocked = steps.filter((s) => s.blocked || s.status === 'blocked').map((s) => ({ id: s.id, blockedBy: s.blockedBy ?? null, reason: s.error?.message ?? null }));
  const defects = [];
  const seen = new Set();
  for (const s of steps) {
    if (s.error?.systemDefect) {
      const key = `${s.error.category}:${s.error.message ?? ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        defects.push({ category: s.error.category, message: s.error.message ?? '', stepIds: [s.id] });
      } else {
        const hit = defects.find((d) => `${d.category}:${d.message}` === key);
        if (hit) hit.stepIds.push(s.id);
      }
    }
  }
  const expectations = (result.expectations ?? []).map((e) => (typeof e === 'string'
    ? { text: e, status: 'unverified', evidence: null }
    : { text: e.text, status: e.status ?? 'unverified', evidence: e.evidence ?? null }));
  const verified = expectations.filter((e) => e.status === 'verified').length;
  return {
    blocked,
    defects,
    expectations,
    coverage: {
      total: expectations.length,
      verified,
      failed: expectations.filter((e) => e.status === 'failed').length,
      unverified: expectations.filter((e) => e.status === 'unverified').length,
      blocked: expectations.filter((e) => e.status === 'blocked').length,
    },
  };
}

function renderSessionSummary(summary) {
  if (!summary) return '';
  const parts = [];
  if (summary.finishError) {
    parts.push(`<p class="err">收尾失败：${escapeHtml(summary.finishError.message ?? '')}（keep=${escapeHtml(JSON.stringify(summary.finishError.keep ?? []))}）</p>`);
  }
  if (summary.autoSwitch?.status && summary.autoSwitch.status !== 'passed') {
    parts.push(`<p class="degraded">activePage 自动切换失败（${escapeHtml(summary.autoSwitch.at ?? '')}，已继续在当前页执行）：${escapeHtml(summary.autoSwitch.error?.message ?? summary.autoSwitch.status)}</p>`);
  }
  if (summary.errorHistory?.length) {
    const items = summary.errorHistory.map((h) => `${escapeHtml(h.at ?? '')} ${escapeHtml(h.error?.code ?? '')} ${escapeHtml(h.error?.message ?? '')}`).join('<br>');
    parts.push(`<details><summary>已恢复的批次错误（${summary.errorHistory.length} 次）</summary><p class="degraded">${items}</p></details>`);
  }
  if (summary.autoSwitchHistory?.length) {
    const items = summary.autoSwitchHistory.map((h) => `${escapeHtml(h.at ?? '')} ${escapeHtml(h.status ?? '')} ${escapeHtml(h.error?.message ?? '')}`).join('<br>');
    parts.push(`<details><summary>activePage 自动切换失败历史（${summary.autoSwitchHistory.length} 次）</summary><p class="degraded">${items}</p></details>`);
  }
  if (summary.coverage?.total > 0) {
    const c = summary.coverage;
    parts.push(`<p class="meta">预期结果覆盖率：${c.verified}/${c.total} 已验证（失败 ${c.failed ?? 0} / 未验证 ${c.unverified} / 阻塞 ${c.blocked}）</p>`);
    parts.push('<ul class="meta">' + summary.expectations.map((e) => `<li>${badge(e.status)} ${escapeHtml(e.text)}</li>`).join('') + '</ul>');
  }
  if (summary.blocked?.length) {
    parts.push(`<p class="meta">阻塞步骤：${summary.blocked.map((b) => escapeHtml(b.id) + (b.blockedBy ? `（上游 ${escapeHtml(b.blockedBy)}）` : '')).join('、')}</p>`);
  }
  if (summary.defects?.length) {
    parts.push('<details open><summary>系统缺陷（' + summary.defects.length + '）</summary><ul>' +
      summary.defects.map((d) => `<li><code>${escapeHtml(d.category)}</code> ${escapeHtml(d.message)} <span class="meta">（步骤 ${escapeHtml(d.stepIds.join(', '))}）</span></li>`).join('') +
      '</ul></details>');
  }
  return parts.join('\n');
}

function badge(status) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.error;
  return `<span class="badge" style="color:${s.color};background:${s.bg}">${s.label}</span>`;
}

/** 控制台摘要 */
export function renderConsoleSummary(result) {
  const lines = [];
  lines.push('');
  lines.push(`套件：${result.name}`);
  lines.push(`状态：${result.status}    耗时：${formatDuration(result.stats.durationMs)}`);
  lines.push(
    `测试 ${result.stats.tests}（通过 ${result.stats.passed} / 失败 ${result.stats.failed} / 异常 ${result.stats.errored}）` +
      `  行 ${result.stats.rows}（通过 ${result.stats.rowPassed} / 失败 ${result.stats.rowFailed} / flaky ${result.stats.flaky}）`,
  );
  for (const test of result.results) {
    const icon = test.status === 'passed' ? '✔' : '✖';
    lines.push(`  ${icon} ${test.name}  ${test.stats?.rows ?? 0} 行 / ${formatDuration(test.stats?.durationMs ?? 0)}`);
    for (const row of test.rows ?? []) {
      if (row.status === 'passed') continue;
      const rowLabel = row.rowIndex === null ? '' : `[row:${row.rowIndex}]`;
      const failed = (row.steps ?? []).find((s) => s.status === 'failed') ?? (row.steps ?? []).find((s) => s.status !== 'passed');
      const detail = failed
        ? `${failed.id} ${failed.action} [${failed.error?.category ?? 'UNKNOWN'}] ${truncate(failed.error?.message, 120)}`
        : truncate(row.error?.message, 120);
      lines.push(`      ✖ ${rowLabel} ${detail}`);
      const degraded = (row.steps ?? []).filter((s) => s.degraded);
      for (const d of degraded) lines.push(`      ⚠ ${d.id} 降级为 ${d.degraded.fallback}：${truncate(d.degraded.hint, 90)}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

/** HTML 报告 */
export function renderHtmlReport(result) {
  const rows = [];
  for (const test of result.results) {
    rows.push(`<section class="test">
      <h2>${badge(test.status)} ${escapeHtml(test.name)}</h2>
      <p class="meta">${test.stats?.rows ?? 0} 行 · ${formatDuration(test.stats?.durationMs ?? 0)}
        ${test.stats?.flaky ? ` · flaky ${test.stats.flaky}` : ''}</p>
      ${renderTestRows(test)}
    </section>`);
  }

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>测试报告 · ${escapeHtml(result.name)}</title>
<style>
  body { font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; margin: 0; padding: 24px; color: #1f2328; background: #fff; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .summary { color: #57606a; margin-bottom: 20px; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 12px; font-weight: 600; }
  section.test { border: 1px solid #d0d7de; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  section.test h2 { font-size: 16px; margin: 0 0 6px; }
  .meta { color: #57606a; font-size: 13px; margin: 0 0 12px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { border-bottom: 1px solid #eaeef2; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { color: #57606a; font-weight: 600; }
  code { background: #f6f8fa; padding: 1px 4px; border-radius: 4px; font-size: 12px; }
  .err { color: #b42318; }
  .degraded { color: #8a4b00; }
  details summary { cursor: pointer; color: #0969da; font-size: 12px; }
  pre { background: #f6f8fa; padding: 8px; border-radius: 6px; overflow: auto; max-height: 260px; font-size: 12px; }
  figure.shot { margin: 8px 0; }
  figure.shot img { max-width: 100%; border: 1px solid #d0d7de; border-radius: 6px; }
  figure.shot figcaption { color: #57606a; font-size: 12px; margin-top: 4px; }
</style></head>
<body>
  <h1>${escapeHtml(result.name)}</h1>
  <p class="summary">${badge(result.status)}
    测试 ${result.stats.tests}（通过 ${result.stats.passed} / 失败 ${result.stats.failed} / 异常 ${result.stats.errored}）
    · 行 ${result.stats.rows}（通过 ${result.stats.rowPassed} / 失败 ${result.stats.rowFailed} / flaky ${result.stats.flaky}）
    · 耗时 ${formatDuration(result.stats.durationMs)}
    · ${escapeHtml(result.finishedAt)}</p>
  ${renderSessionSummary(result.sessionSummary)}
  ${rows.join('\n')}
</body></html>`;
}

function renderTestRows(test) {
  if (!test.rows || test.rows.length === 0) {
    return test.error ? `<p class="err">${escapeHtml(test.error.message)}</p>` : '<p class="meta">无数据行</p>';
  }
  const body = test.rows
    .map((row) => {
      const rowLabel = row.rowIndex === null ? '—' : String(row.rowIndex);
      const stepRows = (row.steps ?? [])
        .map((s) => {
          const degraded = s.degraded ? `<div class="degraded">降级为 ${escapeHtml(s.degraded.fallback)}：${escapeHtml(s.degraded.hint)}</div>` : '';
          const err = s.error ? `<div class="err">[${escapeHtml(s.error.category)}] ${escapeHtml(s.error.message)}</div>` : '';
          const escalation = s.escalation?.length
            ? `<details><summary>交互升级 ${s.escalation.length} 轮</summary><pre>${escapeHtml(JSON.stringify(s.escalation, null, 2))}</pre></details>`
            : '';
          const images = evidenceImages(s.evidence)
            .map((img) => `<figure class="shot"><img src="${img.uri}" alt="${escapeHtml(img.label)}"><figcaption>${escapeHtml(img.label)}</figcaption></figure>`)
            .join('');
          const evidence = s.evidence
            ? `<details><summary>失败现场</summary>${images}<pre>${escapeHtml(JSON.stringify(redactEvidenceFiles({ url: s.evidence.url, title: s.evidence.title, interactive: s.evidence.interactive, console: s.evidence.console, network: s.evidence.network, business: s.evidence.business, files: s.evidence.files, screenshot: s.evidence.screenshot, diffFile: s.evidence.diffFile }), null, 2))}</pre></details>`
            : '';
          return `<tr>
            <td>${escapeHtml(s.id)}</td>
            <td><code>${escapeHtml(s.action)}</code></td>
            <td>${badge(s.status)}</td>
            <td>${s.durationMs ?? 0} ms</td>
            <td>${escapeHtml(s.intent)}${err}${degraded}${escalation}${evidence}</td>
          </tr>`;
        })
        .join('');
      return `<tr><td colspan="5" class="meta">数据行 ${escapeHtml(rowLabel)} · ${badge(row.status)} · 尝试 ${row.attempts} 次${row.flaky ? ' · flaky' : ''}</td></tr>${stepRows}`;
    })
    .join('');
  return `<table><thead><tr><th>步骤</th><th>动作</th><th>状态</th><th>耗时</th><th>说明</th></tr></thead><tbody>${body}</tbody></table>`;
}

export function formatDuration(ms) {
  if (!ms || ms < 1000) return `${Math.round(ms ?? 0)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)} m ${Math.round((ms % 60000) / 1000)} s`;
}

function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 一次性产出 JSON + HTML 文件内容 */
export function buildReport(result) {
  return {
    json: JSON.stringify(result, null, 2),
    html: renderHtmlReport(result),
    summary: renderConsoleSummary(result),
  };
}
