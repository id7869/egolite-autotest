/**
 * 会话管理（方案 §7.2「建会话 / 逐步骤执行 / 收尾」的核心）。
 *
 * 设计要点：
 * - 一个会话 = 一个 ego Space（`spaceName`）+ 逐步累积的步骤结果；
 * - 会话期间调用 `executeSteps(..., { finish:false })` 保持 Space 存活，
 *   下一次调用按同名 Space 重新附着（库层已实测可行）；
 * - 收尾时 `finishSession` 执行一次 `finish:true` 关闭 Space。
 *
 * 本模块不直接 spawn ego：执行通过注入的 runner（默认 executeSteps），便于单测。
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildReport, redactEvidenceFiles } from '../core/report.mjs';

export const SESSION_STATUSES = ['created', 'running', 'waiting_human', 'finished', 'cancelled', 'error'];

export class SessionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
    Object.assign(this, details);
  }
}

function nowIso() {
  return new Date().toISOString();
}

export class SessionManager {
  /**
   * @param {object} options
   * @param {Function} options.runner async (steps, opts) => { data, exitCode, stderr }
   * @param {string} options.runsRoot 产物根目录
   * @param {number} [options.maxSessions] 内存中保留的会话数上限
   */
  constructor(options) {
    if (typeof options?.runner !== 'function') throw new SessionError('SESSION_INVALID', '缺少 runner');
    this.runner = options.runner;
    this.runsRoot = path.resolve(options.runsRoot ?? path.join(process.cwd(), 'runs'));
    this.maxSessions = options.maxSessions ?? 50;
    // 并发上限：每个活跃会话 = 一个 ego Space/进程，必须有背压
    this.maxActiveSessions = options.maxActiveSessions ?? 8;
    this.sessions = new Map();
    this.counter = 0;
    // 每会话串行队列：避免同一会话的并发请求交错执行（同一 Space 不能并行输入）
    this.queues = new Map();
  }

  /** 在同一会话上串行执行 fn */
  withLock(id, fn) {
    const prev = this.queues.get(id) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    // 保存链尾并清理（避免内存泄漏）
    const tail = next
      .finally(() => {
        if (this.queues.get(id) === tail) this.queues.delete(id);
      })
      .catch(() => undefined); // 队列链吞掉拒绝，错误仍通过 next 抛给调用方
    this.queues.set(id, tail);
    return next;
  }

  /** 创建会话（不启动浏览器；首次 addSteps 时才真正执行） */
  create({ casePath = null, spaceName = null, options = {} } = {}) {
    const active = [...this.sessions.values()].filter((s) => ['created', 'running', 'waiting_human'].includes(s.status)).length;
    if (active >= this.maxActiveSessions) {
      throw new SessionError('SESSION_LIMIT', `活跃会话已达上限（${this.maxActiveSessions}），请先 finish/cancel 旧会话`);
    }
    this.counter += 1;
    const id = `sess_${Date.now().toString(36)}_${this.counter}`;
    const session = {
      id,
      casePath,
      spaceName: spaceName ?? `nl-ego-session-${id}`,
      status: 'created',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      options,
      steps: [],          // 累积的步骤结果
      submittedSteps: [], // 累积的提交步骤（用于录制/固化）
      pending: [],        // 未执行的步骤
      runs: [],           // 每次批次的元信息
      spaceId: null,
      page: null,
      pageAliases: {},
      url: null,
      title: null,
      cancelledRequested: false,
      abort: new AbortController(),
      error: null,
      handoff: null,
      dir: path.join(this.runsRoot, id),
    };
    fs.mkdirSync(session.dir, { recursive: true });
    this.sessions.set(id, session);
    this.evictIfNeeded();
    this.persist(session);
    return this.view(session);
  }

  /** 启动会话：先建/附着 Space，返回真实 spaceId 与 page（方案 §7.2 建会话响应） */
  async start(id) {
    return this.withLock(id, () => this.#start(id));
  }

  async #start(id) {
    const session = this.get(id);
    if (session.spaceId !== null) return this.view(session);
    try {
      const result = await this.runner([], {
        spaceName: session.spaceName,
        finish: false,
        signal: session.abort.signal,
        pageAliases: session.pageAliases,
      });
      session.pageAliases = result?.data?.pageAliases ?? session.pageAliases;
      session.spaceId = result?.data?.spaceId ?? session.spaceId;
      session.page = result?.data?.page ?? session.page;
      session.url = result?.data?.url ?? session.url;
      session.title = result?.data?.title ?? session.title;
    } catch (error) {
      session.status = 'error';
      session.error = { message: String(error?.message ?? error), code: error?.code ?? null };
    }
    session.updatedAt = nowIso();
    this.persist(session);
    return this.view(session);
  }

  get(id) {
    const s = this.sessions.get(id);
    if (s) return s;
    // 服务重启后从 runs/<id>/session.json 恢复只读会话（内存态不可继续执行）
    const recovered = this.loadPersisted(id);
    if (recovered) return recovered;
    throw new SessionError('SESSION_NOT_FOUND', `会话不存在：${id}`);
  }

  /** 从落盘 session.json 恢复（仅用于查询/产物访问） */
  loadPersisted(id) {
    if (!/^sess_[A-Za-z0-9_]+$/.test(String(id))) return null;
    const dir = path.join(this.runsRoot, id);
    const file = path.join(dir, 'session.json');
    if (!fs.existsSync(file)) return null;
    try {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      const session = {
        ...stored,
        id,
        dir,
        options: stored.options ?? {},
        steps: stored.steps ?? [],
        submittedSteps: stored.submittedSteps ?? [],
        runs: stored.runs ?? [],
        cancelledRequested: false,
        abort: new AbortController(),
        error: stored.error ?? null,
        handoff: stored.handoff ?? null,
        status: stored.status === 'finished' || stored.status === 'cancelled' || stored.status === 'error' ? stored.status : 'finished',
      };
      this.sessions.set(id, session);
      return session;
    } catch {
      return null;
    }
  }

  /** 会话视图（对外） */
  view(session) {
    return {
      id: session.id,
      casePath: session.casePath,
      spaceName: session.spaceName,
      spaceId: session.spaceId,
      page: session.page,
      status: session.status,
      url: session.url,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      dir: session.dir,
      handoff: session.handoff,
      error: session.error,
      steps: session.steps.map((st) => (st.evidence
        ? { ...st, evidence: redactEvidenceFiles(st.evidence) }
        : st)),
      runs: session.runs,
      pageAliases: session.pageAliases,
      // created 与「已执行但未收尾」区分（status 语义保持不变，兼容旧客户端）
      executed: session.steps.length > 0,
    };
  }

  /**
   * 提交一批步骤并执行（方案 §7.2 `POST /sessions/{id}/steps`）。
   * 会话保持存活（finish:false），除非显式 finish。
   */
  async addSteps(id, steps, opts = {}) {
    return this.withLock(id, () => this.#addSteps(id, steps, opts));
  }

  async #addSteps(id, steps, { stopOnFailure = true, finish = false } = {}) {
    const session = this.get(id);
    if (session.status === 'finished' || session.status === 'cancelled' || session.cancelledRequested) {
      throw new SessionError('SESSION_CLOSED', `会话已结束：${session.status}`);
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new SessionError('SESSION_INVALID', 'steps 必须是非空数组');
    }
    session.status = 'running';
    session.updatedAt = nowIso();
    this.persist(session);

    let result = null;
    let error = null;
    try {
      result = await this.runner(steps, {
        spaceName: session.spaceName,
        finish: false,
        stopOnFailure,
        timeoutMs: session.options.timeoutMs,
        // 产物落盘（方案 §6.1）：证据 + trace 写入 runs/<sessionId>/evidence/
        evidenceDir: path.join(session.dir, 'evidence'),
        trace: session.options.trace === true,
        stepRetries: session.options.stepRetries,
        signal: session.abort.signal,
        pageAliases: session.pageAliases,
      });
    } catch (e) {
      error = e;
    }

    // 取消请求：runner 返回后不再采纳本批结果，也不再覆盖 cancelled 状态
    if (session.cancelledRequested) {
      session.status = 'cancelled';
      session.updatedAt = nowIso();
      this.persist(session);
      return this.view(session);
    }

    // 记录
    session.submittedSteps.push(...steps);
    const batchResults = result?.data?.steps ?? [];
    session.steps.push(...batchResults);
    session.spaceId = result?.data?.spaceId ?? session.spaceId;
    session.pageAliases = result?.data?.pageAliases ?? session.pageAliases;
    session.url = result?.data?.url ?? session.url;
    session.title = result?.data?.title ?? session.title;
    session.runs.push({
      at: nowIso(),
      requested: steps.length,
      executed: batchResults.length,
      failed: result?.data?.failed ?? null,
      error: error ? String(error?.message ?? error) : null,
    });

    // 人机接管：handoff 步骤之后，Space 控制权在用户
    const handoffStep = batchResults.find((s) => s.handoff);
    if (handoffStep) {
      session.status = 'waiting_human';
      session.handoff = handoffStep.handoff;
    } else if (error) {
      session.status = 'error';
      session.error = { message: String(error?.message ?? error), code: error?.code ?? null };
    } else if (result?.data?.failed) {
      // 失败但会话仍可继续（用户可修正后重试）
      session.status = 'created';
    } else {
      session.status = finish ? 'finished' : 'created';
    }
    session.updatedAt = nowIso();
    this.persist(session);

    if (error) throw error;
    // 注意：这里已在 withLock 内，不能再调用带锁的 finishSession（会自等待死锁）
    if (finish) return this.#finishSession(id);
    return this.view(session);
  }

  /** 读取页面快照（方案 §7.2 `GET /sessions/{id}/snapshot`） */
  async snapshot(id) {
    return this.withLock(id, () => this.#snapshot(id));
  }

  async #snapshot(id) {
    const session = this.get(id);
    if (session.status === 'finished' || session.status === 'cancelled' || session.cancelledRequested) {
      throw new SessionError('SESSION_CLOSED', `会话已结束：${session.status}`);
    }
    const result = await this.runner(
      [{ id: 'snapshot', action: 'snapshot', evidence: { snapshot: true } }],
      { spaceName: session.spaceName, finish: false, signal: session.abort.signal, pageAliases: session.pageAliases },
    );
    const step = result?.data?.steps?.[0];
    session.spaceId = result?.data?.spaceId ?? session.spaceId;
    session.pageAliases = result?.data?.pageAliases ?? session.pageAliases;
    session.page = result?.data?.page ?? session.page;
    session.url = result?.data?.url ?? session.url;
    session.title = result?.data?.title ?? session.title;
    session.updatedAt = nowIso();
    this.persist(session);
    return {
      sessionId: session.id,
      spaceId: session.spaceId,
      page: session.page,
      url: session.url,
      title: session.title,
      snapshot: step?.snapshot ?? null,
      error: step?.error ?? null,
    };
  }

  /** 导出可重放计划（录制，方案 P2-2 的框架侧实现） */
  exportPlan(id, { name } = {}) {
    const session = this.get(id);
    return {
      version: 'nl-ego-plan/1',
      name: name ?? (session.casePath ? path.basename(session.casePath, '.md') : session.spaceName),
      casePath: session.casePath,
      sessionId: session.id,
      generatedAt: new Date().toISOString(),
      steps: session.submittedSteps,
    };
  }

  /** 收尾：关闭 Space、写 steps.jsonl、生成 report.html（方案 §7.2 / §6.1） */
  async finishSession(id) {
    return this.withLock(id, () => this.#finishSession(id));
  }

  async #finishSession(id) {
    const session = this.get(id);
    // 已取消的会话不得被 finish 成 finished/通过
    if (session.status === 'cancelled') return this.view(session);
    try {
      await this.runner([], { spaceName: session.spaceName, finish: true });
    } catch {
      // 关闭失败不阻断收尾
    }
    session.status = 'finished';
    session.updatedAt = nowIso();
    this.writeRunArtifacts(session);
    this.persist(session);
    return { ...this.view(session), reportPath: path.join(session.dir, 'report.html') };
  }

  /** 逐步骤事件流 + HTML 报告 */
  writeRunArtifacts(session) {
    try {
      fs.mkdirSync(session.dir, { recursive: true });
      const jsonl = session.steps.map((s) => JSON.stringify(s)).join('\n');
      fs.writeFileSync(path.join(session.dir, 'steps.jsonl'), jsonl, 'utf8');
      // 报告：把会话包装成 buildReport 需要的结构（error/空会话不得报 passed）
      const hasFailed = session.steps.some((s) => s.status === 'failed');
      const isError = session.status === 'error' || Boolean(session.error);
      const isEmpty = session.steps.length === 0;
      const overall = isError ? 'error' : hasFailed || isEmpty ? 'failed' : 'passed';
      const result = {
        name: session.casePath ?? session.spaceName,
        status: overall,
        startedAt: session.createdAt,
        finishedAt: session.updatedAt,
        stats: {
          tests: 1,
          passed: overall === 'passed' ? 1 : 0,
          failed: overall === 'failed' ? 1 : 0,
          errored: overall === 'error' ? 1 : 0,
          rows: 1,
          rowPassed: overall === 'passed' ? 1 : 0,
          rowFailed: overall === 'failed' ? 1 : 0,
          flaky: 0,
          durationMs: session.steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0),
        },
        results: [
          {
            name: session.casePath ?? session.spaceName,
            status: overall,
            stats: {
              rows: 1,
              passed: overall === 'passed' ? 1 : 0,
              failed: overall === 'failed' ? 1 : 0,
              flaky: 0,
              durationMs: session.steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0),
            },
            rows: [{
              rowIndex: null,
              status: overall,
              attempts: 1,
              steps: session.steps.map((st) => (st.evidence
                ? { ...st, evidence: redactEvidenceFiles(st.evidence) }
                : st)),
            }],
          },
        ],
      };
      if (overall !== 'passed') result.results[0].rows[0].status = overall;
      const report = buildReport(result);
      fs.writeFileSync(path.join(session.dir, 'report.html'), report.html, 'utf8');
      fs.writeFileSync(path.join(session.dir, 'report.json'), report.json, 'utf8');
    } catch {
      // 产物失败不影响收尾
    }
  }

  /**
   * 取消：**不进入串行锁**——正在运行的批次持有锁，若排队等待则永远无法取消。
   * 只设置取消标记并中止执行器；批次返回后见标记即不再采纳结果。
   */
  async cancel(id) {
    return this.#cancel(id);
  }

  #cancel(id) {
    const session = this.get(id);
    if (session.status === 'finished') return this.view(session);
    session.cancelledRequested = true;
    session.status = 'cancelled';
    session.updatedAt = nowIso();
    // 中止正在运行的执行器（kill ego 子进程）
    try { session.abort.abort(); } catch {}
    this.persist(session);
    return this.view(session);
  }

  list() {
    return [...this.sessions.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((s) => ({
        id: s.id,
        status: s.status,
        spaceName: s.spaceName,
        spaceId: s.spaceId,
        url: s.url,
        steps: s.steps.length,
        createdAt: s.createdAt,
      }));
  }

  /** 原子写会话文件（runs/<id>/session.json） */
  persist(session) {
    try {
      fs.mkdirSync(session.dir, { recursive: true });
      const file = path.join(session.dir, 'session.json');
      const tmp = `${file}.tmp`;
      const snapshot = { ...this.view(session), dir: path.basename(session.dir), submittedSteps: session.submittedSteps };
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // 产物落盘失败不影响执行
    }
  }

  evictIfNeeded() {
    if (this.sessions.size <= this.maxSessions) return;
    const finished = [...this.sessions.values()]
      .filter((s) => s.status === 'finished' || s.status === 'cancelled')
      .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1));
    while (this.sessions.size > this.maxSessions && finished.length > 0) {
      this.sessions.delete(finished.shift().id);
    }
  }
}
