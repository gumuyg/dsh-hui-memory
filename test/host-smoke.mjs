/**
 * 宿主接线冒烟：用假 ctx 跑一遍 apply()，验证路由/系统提示/工具/注入都接上了。
 * 这份测试不打网络（注入与工具走本机 sqlite + ollama 时会降级）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../lib/index.js';

const home = mkdtempSync(join(tmpdir(), 'hui-host-'));
process.env.USERPROFILE = home;
process.chdir(home);
writeFileSync('soul.md', '测试工作区的常驻记忆。');
const cleanup = [];
const routes = [];
const sections = [];
const tools = new Map();
const hooks = new Map();

const ctx = {
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  effect(fn) {
    const dispose = fn();
    if (typeof dispose === 'function') cleanup.push(dispose);
    return dispose;
  },
  inject(names, register) {
    return register(this);
  },
  get(name) {
    if (name === 'webServer') {
      return {
        register(route) {
          routes.push(route);
          return () => {};
        }
      };
    }
    if (name === 'systemPrompt') {
      return {
        section(sec) {
          sections.push(sec);
          return () => {};
        }
      };
    }
    return undefined;
  },
  on(event, handler) {
    hooks.set(event, handler);
    return () => {};
  },
  tools: {
    register(tool) {
      // 宿主 tools 服务的硬性要求（缺失会让整个插件条目 failed）
      if (!tool.output || typeof tool.output !== 'object') {
        throw new Error(`tool "${tool.name}" must declare output { schema, render, presentationMeta? }`);
      }
      if (!tool.output.schema) throw new Error(`tool "${tool.name}" must declare output.schema`);
      if (typeof tool.output.render !== 'function') {
        throw new Error(`tool "${tool.name}" must declare output.render`);
      }
      const rendered = tool.output.render({}, { ok: true });
      if (!Array.isArray(rendered) || !rendered.length || typeof rendered[0].text !== 'string') {
        throw new Error(`tool "${tool.name}" output.render must return content parts`);
      }
      tools.set(tool.name, tool);
      return () => {};
    }
  }
};

globalThis.fetch = async () => { throw new Error('offline smoke test'); };
plugin.apply(ctx, { cwd: home, dbPath: join(home, 'hui.db'), soulPath: join(home, 'soul.md') });
assert.equal(process.listeners('uncaughtException').some(fn => fn.name === 'onException'), false);

/* 1) 路由 */
assert.ok(routes.length >= 20, `期望 ≥20 条路由，实际 ${routes.length}`);
const paths = routes.map((r) => r.path).sort();
for (const need of ['/hui-memory/status', '/hui-memory/graph', '/hui-memory/soul', '/hui-memory/spaces', '/hui-memory/dream']) {
  assert.ok(paths.includes(need), `缺路由 ${need}`);
}
console.log('routes:', paths.join(' '));

/* 2) 系统提示 */
const guide = sections.find((s) => s.name === 'hui-memory:guide');
assert.ok(guide, '缺 hui-memory:guide 系统提示段');
assert.ok(guide.text.includes('Soul'), '手册应提到 Soul 只读');
console.log('systemPrompt sections:', sections.map((s) => `${s.name}(${Buffer.byteLength(s.text)}B)`).join(' '));

/* 3) 工具 */
for (const t of ['hui_recall', 'hui_remember', 'hui_touch', 'hui_stat', 'hui_replay', 'hui_spaces', 'hui_dream', 'hui_soul']) {
  assert.ok(tools.has(t), `缺工具 ${t}`);
  assert.ok(tools.get(t).parameters, `${t} 缺 parameters`);
}
assert.ok(!tools.has('hui_soul_write'), '不能有写 Soul 的工具');
console.log('tools:', [...tools.keys()].join(' '));

/* 4) 工具执行（只读的那些） */
const missing = await tools.get('hui_open').execute({ refs: ['missing-test-ref'] }, {});
assert.equal(missing.items[0].ok, false);
assert.deepEqual(missing, JSON.parse(JSON.stringify(missing)), '工具输出必须能无损转换为 JSON');
const stat = await tools.get('hui_stat').execute({}, {});
assert.ok(stat.units >= 0 && stat.links >= 0, 'hui_stat 结构不对');
console.log('hui_stat →', JSON.stringify({ units: stat.units, links: stat.links, pending: stat.pending, soul: stat.soul }));

const spaces = await tools.get('hui_spaces').execute({}, {});
assert.ok(Array.isArray(spaces.spaces) && spaces.spaces.length >= 1, 'hui_spaces 应有至少一个空间');
console.log('hui_spaces →', spaces.spaces.map((s) => `${s.id}:${s.units}`).join(' '));

const soul = await tools.get('hui_soul').execute({}, {});
assert.equal(typeof soul.text, 'string', 'hui_soul 应返回文本');
assert.ok(soul.budget > 0, 'hui_soul 缺预算');
console.log('hui_soul →', `${soul.bytes}${'/'}${soul.budget}B cards=${soul.cards}`);

const dream = await tools.get('hui_dream').execute({ apply: false }, {});
assert.ok(typeof dream.merges === 'number', 'hui_dream 结构不对');
console.log('hui_dream(dry) →', JSON.stringify({ merges: dream.merges, forgotten: dream.forgotten, longClaims: dream.longClaims }));

/* 5) 注入钩子：首轮 + 命中 */
const preStep = hooks.get('agent/pre-step');
assert.ok(preStep, '缺 agent/pre-step 钩子');

const userMsg = { id: 'u1', role: 'user', content: [{ type: 'text', text: '权重是不是只在回放里改？' }], source: { kind: 'user' } };
const decision = { kind: 'enter', messages: [userMsg] };
const out = await preStep({ agent: { session: { id: 'smoke-1', header: { origin: 'main', cwd: process.cwd() } } }, signal: undefined }, async () => decision);
assert.ok(out && out.messages.length >= 1, '注入后消息不能为空');
const injected = out.messages.filter((m) => m.source?.kind === 'plugin:hui-memory');
assert.equal(injected.length, 1, '应注入 1 条 snapshot');
const text = injected[0].content[0].text;
assert.ok(text.includes('洄'), '注入块要有洄的标识');
console.log('injected:', `${Buffer.byteLength(text)}B`, text.split('\n')[0]);

/* 6) subagent 不注入 */
const sub = await preStep({ agent: { session: { id: 's2', header: { origin: 'subagent', cwd: process.cwd() } } }, signal: undefined }, async () => decision);
assert.equal(sub.messages.length, 1, 'subagent 不应被注入');

for (const dispose of cleanup.reverse()) dispose();
process.chdir(tmpdir());
rmSync(home, { recursive: true, force: true });
console.log('\n✓ 宿主接线冒烟通过');
