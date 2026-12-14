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
  dialog: 50,
  other: 2000,
};

function bucketOf(method) {
  if (!method) return 'other';
  if (method === 'Runtime.consoleAPICalled') return 'console';
  if (method.startsWith('Network.')) return 'network';
  if (method === 'Page.screencastFrame') return 'screencast';
  if (method === 'Page.javascriptDialogOpening' || method === 'Page.javascriptDialogClosed') return 'dialog';
  if (method.startsWith('Tracing.')) return 'trace';
  return 'other';
}

export function createEventPump(page, options = {}) {
  const intervalMs = options.intervalMs ?? 120;
  const buffers = { console: [], network: [], screencast: [], trace: [], dialog: [], other: [] };
  let timer = null;
  let running = false;
  // 串行队列：flush 不能因为「正在 drain」就直接返回，否则 resetConsoleErrors 形同虚设
  let chain = Promise.resolve();
  let navSeq = 0;
  let lastNavAt = 0;

  const doDrain = async () => {
    try {
      const events = await page.events();
      if (!Array.isArray(events) || events.length === 0) return;
      const receivedAt = Date.now();
      for (const event of events) {
        // 主帧导航：CDP 事件按产生顺序到达，导航事件之前的 console 属于旧页，直接丢弃
        if (event.method === 'Page.frameNavigated' && !event.params?.frame?.parentId) {
          buffers.console.length = 0;
          navSeq += 1;
          lastNavAt = receivedAt;
        }
        const bucket = bucketOf(event.method);
        const list = buffers[bucket];
        // ego 的 console 事件不带 timestamp：用进入泵的时间做相对时间窗
        list.push({ ...event, _receivedAt: receivedAt, _navSeq: navSeq });
        const cap = CAPS[bucket];
        if (list.length > cap) list.splice(0, list.length - cap);
      }
    } catch {
      // 页面关闭/切换时 drain 失败是正常的
    }
  };

  /** flush = 排在所有在途 drain 之后，再执行一次真正的 page.events() */
  const drainOnce = () => {
    chain = chain.then(doDrain, doDrain);
    return chain;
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
    /** 等一个完整泵周期：导航后先让 frameNavigated/console 的顺序稳定 */
    async settle() {
      await drainOnce();
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      await drainOnce();
    },
    /** 当前主帧导航代际（每次 frameNavigated +1） */
    navSeq() {
      return navSeq;
    },
    lastNavAt() {
      return lastNavAt;
    },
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
