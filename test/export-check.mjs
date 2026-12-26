/**
 * 导出包自检：模拟 DSH 宿主（含 ctx.inject 延迟注入），确认路由 / 提示段 / 工具 / 注入钩子都接上。
 * 用法：node test/export-check.mjs [插件目录]
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const testCwd = mkdtempSync(join(tmpdir(), 'hui-host-smoke-'));
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const dir = process.argv[2] || '.';
try {
const mod = await import(pathToFileURL(resolve(dir, 'lib/index.js')).href);

const routes = [];
const sections = [];
const tools = new Map();
const hooks = new Map();
const services = new Map();

const webServer = { register(r) { routes.push(r); return () => {}; } };
const systemPrompt = { section(s) { sections.push(s); return () => {}; } };
const toolApi = {
  register(t) {
    if (tools.has(t.name)) throw new Error(`duplicate tool ${t.name}`);
    if (!t.parameters) throw new Error(`${t.name} 缺 parameters`);
    if (!t.output || !t.output.schema) throw new Error(`${t.name} 缺 output.schema`);
    tools.set(t.name, t);
    return () => tools.delete(t.name);
  }
};

services.set('webServer', webServer);
services.set('systemPrompt', systemPrompt);
services.set('tools', toolApi);

const ctx = {
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  effect(fn) {
    const d = fn();
    return typeof d === 'function' ? d : () => {};
  },
  get: (n) => services.get(n),
  inject(names, cb) {
    const list = Array.isArray(names) ? names : [names];
    if (!list.every((n) => services.has(n))) return () => {};
    return cb(ctx);
  },
  on(ev, fn) { hooks.set(ev, fn); return () => {}; },
  tools: toolApi
};

assert.equal(typeof mod.apply, 'function', '要导出 apply');
mod.apply(ctx, { cwd: testCwd, dbPath: join(testCwd, 'hui.db'), dryRun: true });
await new Promise((r) => setTimeout(r, 60));

assert.ok(routes.length >= 20, `路由太少：${routes.length}`);
for (const need of ['/hui-memory/status', '/hui-memory/graph', '/hui-memory/soul', '/hui-memory/replay', '/hui-memory/doc-add']) {
  assert.ok(routes.some((r) => r.path === need), `缺路由 ${need}`);
}
const page = routes.find(r => r.path === '/hui-memory/star-page');
const res = { setHeader() {}, end(body) { this.html = body.toString(); } };
page.handler({ method: 'GET' }, res);
assert.equal(res.statusCode, 200);
assert.ok(res.html.includes('window.__ModuleLoader__.load(') && !res.html.includes('@@CLIENT_JS@@'), '星图脚本缺失');
const guide = sections.find((s) => s.name === 'hui-memory:guide');
assert.ok(guide && guide.text.includes('洄'), '缺系统提示段 hui-memory:guide');

for (const t of ['hui_recall', 'hui_remember', 'hui_stat', 'hui_replay', 'hui_loop', 'hui_doc_add', 'hui_intake', 'hui_reflect']) {
  assert.ok(tools.has(t), `缺工具 ${t}`);
}
assert.ok(hooks.size === 0 || hooks.get('agent/pre-step'), '缺 pre-step 钩子');

console.log(`✓ 导出包自检通过：路由 ${routes.length} 条 · 工具 ${tools.size} 个 · 提示段 ${sections.length} 个 · 钩子 ${[...hooks.keys()].join(',')}`);
} catch (err) {
  console.error("✗ 自检失败：" + (err && err.message ? err.message : err));
  process.exit(1);
}
