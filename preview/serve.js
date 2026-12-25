/**
 * 本地预览 / 冒烟测试服务器：不装进 DSH，也能把工作台的接口 + 界面跑起来。
 *   node preview/serve.js [--port 51123] [--db path]
 *
 * 打开 http://127.0.0.1:51123/ 就能看到工作台本体（数据来自真实的 hui.db）。
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../lib/config.js';
import { HuiService } from '../lib/service.js';
import { makeRoutes } from '../lib/routes.js';
import { createWorkspaceStore } from '../lib/workspaces.js';
import { buildStarGraph } from '../lib/star-graph.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '..');

const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = Number(portIdx >= 0 ? args[portIdx + 1] : 51123) || 51123;
const dbIdx = args.indexOf('--db');
const cfg = resolveConfig(dbIdx >= 0 ? { dbPath: args[dbIdx + 1] } : {}, join(root, '..'));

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
  defaultCwd: process.env.HUI_PREVIEW_CWD || process.cwd(),
  dbPathOf: (cwd) => resolveConfig({ dbPath: '.hui/hui.db' }, cwd).dbPath
});

const routes = makeRoutes({
  cwdInfo: () => wsStore.cwdInfo(),
  pinCwd: (dir) => wsStore.pinCwd(dir),
  service,
  resolveSpace: (spaceId) => serviceFor(spaceId),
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
  const route = routes.find((r) => r.path === url.pathname);
  if (route) return route.handler(req, res);

  // 全量星图 JSON 端点：网页端渲染所有记忆点（不设 150 上限）
  if (url.pathname === '/star') {
    const svc = serviceFor(url.searchParams.get('space') || 'default');
    const out = buildStarGraph(svc.store, {
      after: Number(url.searchParams.get('after')) || 0,
      minW: Number(url.searchParams.get('minW')) || 0.1,
      limit: Number(url.searchParams.get('limit')) || 0
    });
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(out));
    return;
  }

  const rel = url.pathname === '/' ? '/preview/index.html' : url.pathname;
  const file = normalize(join(root, rel));
  if (!file.startsWith(root)) {
    res.statusCode = 403;
    return res.end('forbidden');
  }
  try {
    const buf = await readFile(file);
    res.setHeader('content-type', MIME[extname(file)] || 'application/octet-stream');
    res.setHeader('cache-control', 'no-store');
    res.end(buf);
  } catch {
    res.statusCode = 404;
    res.end('not found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[hui-preview] http://127.0.0.1:${port}/  db=${cfg.dbPath}`);
});

process.on('SIGINT', () => {
  for (const s2 of services.values()) s2.close();
  server.close(() => process.exit(0));
});

