/**
 * 本地预览 / 冒烟测试服务器：不装进 DSH，也能把工作台的接口 + 界面跑起来。
 *   node preview/serve.js [--port 51123] [--db path]
 *
 * 打开 http://127.0.0.1:51123/ 就能看到工作台本体（数据来自真实的 hui.db）。
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../lib/config.js';
import { HuiService } from '../lib/service.js';
import { makeRoutes } from '../lib/routes.js';
import { createWorkspaceStore } from '../lib/workspaces.js';
import { getSpace } from '../lib/spaces.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '..');

const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 51123;
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port 必须是 0 到 65535 的整数');
const dbIdx = args.indexOf('--db');
const cfg = resolveConfig(dbIdx >= 0 ? { dbPath: args[dbIdx + 1] } : {}, root);

const services = new Map();
function serviceFor(spaceId) {
  const key = String(spaceId || 'default');
  if (!services.has(key)) {
    const svc = new HuiService(cfg, key);
    svc.cwd = process.env.HUI_PREVIEW_CWD || process.cwd();
    services.set(key, svc);
  }
  return services.get(key);
}
const service = serviceFor('default');
const wsStore = createWorkspaceStore({
  home: join(cfg.dbDir, 'preview-home'),
  defaultCwd: process.env.HUI_PREVIEW_CWD || process.cwd(),
  dbPathOf: (cwd) => resolveConfig({ dbPath: '.hui/hui.db' }, cwd).dbPath
});

const routes = makeRoutes({
  cwdInfo: () => wsStore.cwdInfo(),
  pinCwd: (dir) => wsStore.pinCwd(dir),
  service,
  resolveSpace: (spaceId) => getSpace(service.base, spaceId) ? serviceFor(spaceId) : null,
  logger: { info: (m) => console.log(m), warn: (m) => console.warn(m) }
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  // 旧 /star 别名保留，但共用真实路由的 Host、Origin、回环、方法和空间校验。
  const routePath = url.pathname === '/star' ? '/hui-memory/star' : url.pathname;
  const route = routes.find((r) => r.path === routePath);
  if (route) return route.handler(req, res);

  const allowed = new Map([
    ['/', 'preview/index.html'],
    ['/preview/index.html', 'preview/index.html'],
    ['/preview/star.html', 'preview/star.html'],
    ['/lib/client.js', 'lib/client.js'],
    ['/vendor/three.min.js', 'vendor/three.min.js'],
    ['/star-static/app.js', 'lib/star-static/app.js'],
    ['/star-static/style.css', 'lib/star-static/style.css']
  ]);
  const rel = allowed.get(url.pathname);
  if (!rel || !['GET', 'HEAD'].includes(req.method)) {
    res.statusCode = 404;
    return res.end('not found');
  }
  const file = join(root, rel);
  try {
    const buf = await readFile(file);
    res.setHeader('content-type', MIME[extname(file)] || 'application/octet-stream');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch {
    res.statusCode = 404;
    res.end('not found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[hui-preview] http://127.0.0.1:${server.address().port}/  db=${cfg.dbPath}`);
});

process.on('SIGINT', () => {
  for (const s2 of services.values()) s2.close();
  server.close(() => process.exit(0));
});

