/**
 * 事件泵：单个后台消费者持续 drain `page.events()` 到内存缓冲。
 *
 * 为什么需要：ego 的 `page.events()` 是**消耗式**的（读取即清空该 Page 的缓冲）。
 * 多个消费者（证据采集 / 网络断言 / 健康检查 / 视频帧）各自调用会互相偷事件，
 * 导致「断言时网络事件已被证据收集读走」这类随机失败。
 *
 * 设计：
 * - 每 `intervalMs` 调一次 `page.events()`，按 method 分桶追加；
 * - 每个桶有上限（防止长会话内存膨胀）；
 * - 提供 `snapshot(kind)` 读取副本、`clear()` 清空、`waitFor(predicate)` 等待新事件。
 */

const CAPS = {
  console: 2000,
  network: 5000,
  screencast: 3000,
  trace: 5000,
  other: 2000,
};

function bucketOf(method) {
  if (!method) return 'other';
  if (method === 'Runtime.consoleAPICalled') return 'console';
  if (method.startsWith('Network.')) return 'network';
  if (method === 'Page.screencastFrame') return 'screencast';
  if (method.startsWith('Tracing.')) return 'trace';
  return 'other';
}

export function createEventPump(page, options = {}) {
  const intervalMs = options.intervalMs ?? 120;
  const buffers = { console: [], network: [], screencast: [], trace: [], other: [] };
  let timer = null;
  let running = false;
  let pumping = null;

  const drainOnce = async () => {
    if (pumping) return; // 避免并发 drain
    pumping = (async () => {
      try {
        const events = await page.events();
        if (!Array.isArray(events) || events.length === 0) return;
        const receivedAt = Date.now();
        for (const event of events) {
          const bucket = bucketOf(event.method);
          const list = buffers[bucket];
          // ego 的 console 事件不带 timestamp：用进入泵的时间做相对时间窗
          list.push({ ...event, _receivedAt: receivedAt });
          const cap = CAPS[bucket];
          if (list.length > cap) list.splice(0, list.length - cap);
        }
      } catch {
        // 页面关闭/切换时 drain 失败是正常的
      }
    })();
    try {
      await pumping;
    } finally {
      pumping = null;
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      // 立即 drain 一次，再定时
      void drainOnce();
      timer = setInterval(() => { void drainOnce(); }, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
    },
    async stop() {
      running = false;
      if (timer) clearInterval(timer);
      timer = null;
      await drainOnce();
    },
    /** 强制立即 drain 一次（断言/证据前调用可拿到最新事件） */
    flush: drainOnce,
    /** 读取某类事件副本 */
    snapshot(kind) {
      return [...(buffers[kind] ?? [])];
    },
    all() {
      return [...buffers.console, ...buffers.network, ...buffers.screencast, ...buffers.trace, ...buffers.other];
    },
    clear(kind) {
      if (kind) buffers[kind] = [];
      else for (const k of Object.keys(buffers)) buffers[k] = [];
    },
    sizes() {
      return Object.fromEntries(Object.entries(buffers).map(([k, v]) => [k, v.length]));
    },
  };
}
