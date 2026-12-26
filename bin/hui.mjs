#!/usr/bin/env node
/**
 * 洄 · CLI（v0.3）
 *
 * 所有命令都和插件 / 工作台共用 HuiService 这一条代码路径 ——
 * 这样「CLI 写出来的向量」和「界面读到的向量」永远是同一种编码。
 *
 * 用法：
 *   hui stat                    看库的整体状态
 *   hui migrate                 建表 / 补表（幂等）
 *   hui recall <query>          跑一次召回，打印命中与分数构成
 *   hui replay [--write]        回放（默认 dry-run，--write 才落库）
 *   hui soul                    组装常驻注入块（Soul）
 *   hui reindex [--dry-run]     按当前 embedding 模型重算全部向量
 *   hui seed [--reset]          灌 24 条演示数据
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../lib/config.js';

const args = process.argv.slice(2);
const flags = new Set();
const options = new Map();
const positional = [];
let literal = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--' && !literal) { literal = true; continue; }
  if (!literal && /^--(db|soul)(=|$)/.test(arg)) {
    const eq = arg.indexOf('=');
    const key = arg.slice(2, eq < 0 ? undefined : eq);
    const value = eq < 0 ? args[++i] : arg.slice(eq + 1);
    if (!value || value.startsWith('--')) {
      console.error('[hui] --' + key + ' 需要路径值');
      process.exit(1);
    }
    options.set(key, value);
  } else if (!literal && arg.startsWith('--')) flags.add(arg);
  else positional.push(arg);
}
const cmd = flags.has('--help') ? 'help' : positional[0] || 'help';
function opt(name, fallback) { return options.get(name) ?? fallback; }

const BAR = '─'.repeat(56);

function line(label, value) {
  console.log(`  ${String(label).padEnd(12)} ${value}`);
}

function makeConfig() {
  return resolveConfig(
    {
      dbPath: opt('db', process.env.HUI_DB_PATH) || findUp('.hui/hui.db'),
      soulPath: opt('soul', process.env.HUI_SOUL_PATH) || findUp('.hui/soul.md')
    },
    process.cwd()
  );
}

/**
 * 从 cwd 往上找已有的 .hui/xxx（最多 4 层），找不到就按 cwd 的相对默认。
 * 这样在插件子目录里敲 hui stat，看到的仍然是工作区那一份库。
 */
function findUp(rel) {
  let dir = process.cwd();
  for (let i = 0; i < 4; i++) {
    const candidate = join(dir, rel);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

async function withService(fn) {
  const { HuiService } = await import('../lib/service.js');
  const service = new HuiService(makeConfig());
  try {
    return await fn(service);
  } finally {
    service.close();
  }
}

// ─── stat ───────────────────────────────────────────────────
async function cmdStat() {
  await withService(async (service) => {
    const s = service.status();
    const st = s.stats || {};
    const by = st.byStatus || {};
    console.log(`\n${BAR}\n洄 · 记忆库状态\n${BAR}`);
    line('库文件', s.dbPath);
    line('单元', st.units ?? 0);
    line('连接', st.links ?? 0);
    line('固化层', by.fixed ?? 0);
    line('深水区', by.deep ?? 0);
    line('冲突', by.conflict ?? 0);
    line('待结算', st.pending ?? 0);
    line('执据', st.receipts ?? 0);
    line('平均强度', Number(st.avgStrength || 0).toFixed(3));
    line('向量', st.vectors ?? 0);
    line('Soul 预算', `${s.soul.bytes} / ${s.soul.budget} 字节（${s.soul.cards} 张主题卡）`);
    line('嵌入', `${s.embedding.model} / dim ${s.embedding.dim}`);
    line('维度一致', Number(s.embedding.dim) === Number(s.embedding.configuredDim) ? '是' : '否（需要 reindex）');
    line('上次回放', s.replay.lastAt ? new Date(s.replay.lastAt * 1000).toLocaleString() : '从未');
    console.log(`${BAR}\n`);
  });
}

// ─── migrate ────────────────────────────────────────────────
async function cmdMigrate() {
  await withService(async (service) => {
    const stats = service.store.stats();
    console.log(`\n${BAR}\n洄 · migrate\n${BAR}`);
    line('库文件', service.cfg.dbPath);
    line('单元', stats.units);
    line('schema', service.store.metaGet('schema_version') || '6');
    line('嵌入模型', service.store.metaGet('embedding_model') || '未绑定');
    line('嵌入维度', service.store.metaGet('embedding_dim') || '未绑定');
    console.log(`${BAR}\n`);
  });
}

// ─── recall ─────────────────────────────────────────────────
async function cmdRecall(query) {
  const q = (query || '').trim();
  if (!q) {
    console.error('[hui] recall 需要查询词，例如：hui recall "权重怎么改"');
    process.exit(1);
  }
  await withService(async (service) => {
    const res = await service.recall(q);
    console.log(`\n${BAR}\n洄 · recall：${q}\n${BAR}`);
    for (const h of res.hits) {
      const c = h.cos === null || h.cos === undefined ? '—' : Number(h.cos).toFixed(3);
      console.log(
        `  ${h.score.toFixed(3)}  cos ${c}  s ${Number(h.strength).toFixed(2)}  ${String(h.status).padEnd(8)} ${h.claim}`
      );
    }
    const d = res.debug || {};
    console.log(`\n  候选 向量=${d.vector} FTS=${d.fts} 单跳扩展=${d.expanded} 丢弃=${d.dropped}`);
    if (d.dimMismatch) console.log(`  ⚠ ${d.dimMismatch}`);
    if (d.embedError) console.log(`  ⚠ 嵌入失败：${d.embedError}`);
    console.log(`${BAR}\n`);
  });
}

// ─── replay ─────────────────────────────────────────────────
async function cmdReplay() {
  const dryRun = !flags.has('--write');
  await withService(async (service) => {
    const report = await service.replay({ dryRun });
    console.log(`\n${BAR}\n洄 · replay（${dryRun ? 'dry-run，不落库' : '落库'}）\n${BAR}`);
    for (const step of report.steps || []) {
      console.log(`  ${String(step.step).padStart(2)}. ${String(step.name).padEnd(11)} ${String(step.detail || '').slice(0, 80)}`);
    }
    const changes = report.changes || [];
    console.log(`\n  变更 ${changes.length} 笔${changes.length ? '：' : ''}`);
    for (const c of changes.slice(0, 20)) {
      const before = c.before === null || c.before === undefined ? '—' : Number(c.before).toFixed(3);
      const after = c.after === null || c.after === undefined ? '—' : Number(c.after).toFixed(3);
      console.log(`    ${String(c.op).padEnd(10)} ${String(c.target).padEnd(6)} ${before} → ${after}   ${c.reason || ''}`);
    }
    console.log(`${BAR}\n`);
  });
}

// ─── soul ───────────────────────────────────────────────────
async function cmdSoul() {
  await withService(async (service) => {
    const soul = service.soul();
    console.log(`\n${BAR}\n洄 · 常驻注入块（${soul.bytes} / ${soul.budget} 字节）\n${BAR}`);
    console.log(soul.text);
    console.log(`${BAR}\n`);
    if (soul.cardsCount !== undefined) console.log(`  主题卡 ${soul.cardsCount} 张 · Soul 正文 ${(soul.soulText || '').length} 字符（只由人在「记忆系统 → Soul」里改）`);
  });
}

// ─── reindex ────────────────────────────────────────────────
async function cmdReindex() {
  const dryRun = flags.has('--dry-run');
  await withService(async (service) => {
    const before = service.store.stats();
    const probe = await service.probeEmbedder(true);
    console.log(`\n${BAR}\n洄 · reindex${dryRun ? '（dry-run）' : ''}\n${BAR}`);
    if (!probe.ok) {
      console.error(`  ✗ embedding 不可用：${probe.error}`);
      console.log(`${BAR}\n`);
      process.exit(1);
    }
    line('单元', before.units);
    line('现有向量', service.store.vectorCount());
    line('模型', `${probe.model} / dim ${probe.dim}`);
    if (dryRun) {
      console.log('\n  dry-run：不写库。去掉 --dry-run 才真正重算。');
      console.log(`${BAR}\n`);
      return;
    }

    const metaDim = Number(service.store.metaGet('embedding_dim') || 0);
    if (metaDim && metaDim !== probe.dim) console.log(`  ⚠ 维度变化 ${metaDim} → ${probe.dim}，新向量全部就绪后才替换`);

    const res = await service.fillVectors({ force: true });
    line('已重算', res.embedded ?? 0);
    line('向量总数', res.total ?? service.store.vectorCount());
    line('状态', res.ok ? 'ok' : `失败：${res.error}`);
    console.log(`${BAR}\n`);
    if (!res.ok) process.exit(1);
  });
}

// ─── dream ──────────────────────────────────────────────────
async function cmdDream() {
  const apply = flags.has('--apply');
  await withService(async (service) => {
    const res = await service.dream({ apply });
    console.log(`\n${BAR}\n洄 · 反思（${apply ? '落库' : '只看不改'}）\n${BAR}`);
    line('合并同义', (res.clusters || []).length);
    for (const m of (res.clusters || []).slice(0, 10)) {
      console.log(`    · 并入 ${m.keep}  ←  ${m.drop.join(', ')}`);
      console.log(`      ${m.keepClaim}`);
    }
    line('沉底清掉', (res.prune || []).length);
    for (const f of (res.prune || []).slice(0, 10)) {
      console.log(`    · ${f.id}  ${f.claim}`);
    }
    line('主张过长', (res.longClaims || []).length);
    for (const l of (res.longClaims || []).slice(0, 10)) {
      console.log(`    · ${l.id}  ${l.len} 字  ${l.claim}`);
    }
    if (!apply) console.log('\n  只看不改。确认无误加 --apply 才落库。');
    console.log(`${BAR}\n`);
  });
}

// ─── spaces ─────────────────────────────────────────────────
async function cmdSpaces() {
  await withService(async (service) => {
    const list = service.spaces();
    console.log(`\n${BAR}\n洄 · 记忆空间\n${BAR}`);
    for (const sp of list) {
      console.log(
        `  ${sp.current ? '●' : ' '} ${sp.id.padEnd(14)} ${String(sp.name).padEnd(10)} ${sp.units} 单元 / ${sp.links} 连接 · Soul ${sp.soulBytes}B`
      );
      if (sp.description) console.log(`      ${sp.description}`);
    }
    const pv = service.providers();
    console.log(`\n  接入（${pv.length}）`);
    for (const p of pv) {
      console.log(
        `    ${p.id.padEnd(12)} ${String(p.kind).padEnd(7)} ${p.endpoint}${p.hasKey ? '  ✓ 有 key' : ''}`
      );
    }
    console.log(`${BAR}\n`);
  });
}

// ─── seed ───────────────────────────────────────────────────
function cmdSeed() {
  const script = fileURLToPath(new URL('../lib/seed-demo.js', import.meta.url));
  const seedArgs = [...flags].filter(f => f !== '--help');
  for (const [k,v] of options) seedArgs.push('--'+k,v);
  return new Promise((resolve,reject)=>{
    const child = spawn(process.execPath, [script, ...seedArgs], { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => { process.exitCode = code ?? 1; resolve(); });
  });
}

// ─── help ───────────────────────────────────────────────────
function showHelp() {
  console.log(`
洄 · hui —— 独立记忆库命令行

  hui stat                     库的整体状态
  hui migrate                  建表 / 补齐表（幂等）
  hui recall <query>           跑一次召回，看命中与分数构成
  hui replay [--write]         回放（默认 dry-run）
  hui soul                     看常驻注入块
  hui reindex [--dry-run]      按当前模型重算全部向量
  hui dream [--apply]          反思：合并同义 / 清沉底 / 标长主张（默认只看）
  hui spaces                   记忆空间与模型接入
  hui seed [--reset --db <独立演示库>] 灌演示数据

全局参数：
  --db <path>                  数据库（默认 $HUI_DB_PATH 或 .hui/hui.db）
  --soul <path>                soul.md（默认 $HUI_SOUL_PATH 或 .hui/soul.md）
`);
}

const table = {
  stat: cmdStat,
  migrate: cmdMigrate,
  recall: () => cmdRecall(positional.slice(1).join(' ')),
  replay: cmdReplay,
  soul: cmdSoul,
  reindex: cmdReindex,
  seed: cmdSeed,
  dream: cmdDream,
  spaces: cmdSpaces,
  help: showHelp,
  '--help': showHelp,
  '-h': showHelp
};

const run =
  table[cmd] ||
  (() => {
    console.error(`[hui] 不认识的命令：${cmd}\n`);
    showHelp();
    process.exit(1);
  });

Promise.resolve().then(run).catch((err) => {
  console.error(`[hui] ERROR: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
