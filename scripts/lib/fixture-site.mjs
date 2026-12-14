/**
 * 本地夹具站点：零依赖静态文件服务器。
 *
 * 替代 `python -m http.server`，保证 Windows/macOS/Linux 行为一致，
 * 发布门禁不再依赖机器上是否安装 Python。
 *
 * 用法（脚本内）：
 *   const site = await startFixtureSite({ root, port: 0 });
 *   site.url / site.port / await site.close()
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function notFound(res) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end('not found');
}

function forbidden(res) {
  res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end('forbidden');
}

/**
 * @param {{root:string, port?:number, host?:string}} options
 * @returns {Promise<{url:string, host:string, port:number, server:http.Server, close:()=>Promise<void>}>}
 */
export function startFixtureSite({ root, port = 0, host = '127.0.0.1' } = {}) {
  if (!root) throw new Error('startFixtureSite 需要 root');
  const siteRoot = path.resolve(root);

  const server = http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('method not allowed');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', `http://${host}`).pathname);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('bad request');
      return;
    }

    let file = path.resolve(siteRoot, `.${pathname}`);
    if (file !== siteRoot && !file.startsWith(siteRoot + path.sep)) {
      forbidden(res);
      return;
    }

    let stat = await fs.promises.stat(file).catch(() => null);
    if (stat?.isDirectory()) {
      file = path.join(file, 'index.html');
      stat = await fs.promises.stat(file).catch(() => null);
    }
    if (!stat?.isFile()) {
      notFound(res);
      return;
    }

    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': stat.size,
      // 回归会重复访问同一页面；禁缓存避免旧 HTML/脚本干扰（与旧 python server 的语义差异也消除）
      'cache-control': 'no-store',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      resolve({
        server,
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        close: () => new Promise((done) => {
          // 浏览器 keep-alive 可能挂着连接，先断开再关闭，避免门禁进程退不出去
          server.closeAllConnections?.();
          server.close(() => done());
        }),
      });
    });
  });
}
