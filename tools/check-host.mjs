// 装完之后体检：能不能在正在跑的 DSH 里摸到本插件
//
// 用法：node tools/check-host.mjs [--port 7884]
//   不给 --port 就去监听表里找「像 DSH 的端口」（有 /api 或返回 HTML 首页的）。
//
// 判定逻辑：
//   1. 包解析（exports 里的三条子路径）
//   2. bundle 补丁形状（顶层必须是 - insert:）
//   3. 宿主 HTTP：/hui-memory/status 通 → 插件已加载
//      /hui-memory/status 404 但 / 通 → 宿主在跑、插件没加载（多半没重启）
//      都连不上 → 宿主没跑

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

const profileIdx = process.argv.indexOf('--profile');
const profile = resolve(profileIdx >= 0 && process.argv[profileIdx + 1] || process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop'));
const require = createRequire(join(profile, 'package.json'));

const argPort = (() => {
  const i = process.argv.indexOf('--port');
  return i > 0 ? Number(process.argv[i + 1]) : 0;
})();

const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => console.log(`  ✗ ${m}`);
const info = (m) => console.log(`  · ${m}`);

console.log('一、包解析');
let patchPath = '';
for (const [label, spec] of [
  ['dsh-hui-memory', 'dsh-hui-memory'],
  ['…/client', 'dsh-hui-memory/client'],
  ['…/cordis.patch.yml', 'dsh-hui-memory/cordis.patch.yml']
]) {
  try {
    const p = require.resolve(spec);
    if (label.includes('patch')) patchPath = p;
    ok(`${label} → ${p.replace(/\\/g, '/').split('/node_modules/').pop()}`);
  } catch (e) {
    bad(`${label} 解析不了：${e.code || e.message}`);
  }
}

console.log('\n二、bundle 补丁形状');
if (!patchPath) {
  bad('拿不到补丁路径，跳过');
} else {
  const text = readFileSync(patchPath, 'utf8');
  const hasInsert = /^- insert:/m.test(text);
  const bareRow = /^- id:/m.test(text.replace(/^\s*#.*$/gm, ''));
  if (hasInsert && !bareRow) ok('顶层是 - insert: 块（和 mnemon/meow 一致）');
  else if (bareRow) bad('顶层还有裸 `- id:` 行 —— 那样插不进层栈，改成 insert');
  else bad('没找到 - insert:');
}

function listening() {
  try {
    if (process.platform !== 'win32') return []; // Linux/macOS 请明确传 --port，避免猜宿主。
    const out = execSync('netstat -ano -p tcp', { encoding: 'utf8', windowsHide: true });
    const ports = new Set();
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/TCP\s+\S+:(\d+)\s+\S+\s+LISTENING/i);
      if (m) ports.add(Number(m[1]));
    }
    return [...ports];
  } catch {
    return [];
  }
}

async function withTimeout(ms, fn) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probe(port) {
  const r = await withTimeout(1500, (signal) => fetch(`http://127.0.0.1:${port}/hui-memory/status`, { signal }));
  const hui = r ? r.status : 0;
  if (!hui) return { hui: 0, dsh: false };

  // 对面真是 DSH 吗？
  //   401 → 是 DSH（它给 HTTP 上了令牌校验，没带凭证的一律 401）
  //   200 且首页含 __DSH_BOOT__ → 是 DSH（桌面端免鉴权时）
  //   200 但没这个标记 → 不是 DSH（比如我自己的预览服务）
  const home = await withTimeout(1500, (signal) => fetch(`http://127.0.0.1:${port}/`, { signal }));
  if (!home) return { hui, dsh: false };
  if (home.status === 401) return { hui, dsh: true };
  const html = await home.text().catch(() => '');
  return { hui, dsh: html.includes('__DSH_BOOT__') };
}

console.log('\n三、宿主 HTTP');
const ports = argPort ? [argPort] : listening().filter((p) => p > 1024 && p < 65535);
const candidates = [];
for (const p of ports.slice(0, 200)) {
  const r = await probe(p);
  if (r.hui === 200 && r.dsh) candidates.push({ p, hui: 200 });
  else if (r.hui === 200 && !r.dsh) info(`端口 ${p} 有 /hui-memory/* 但不是 DSH（我的预览服务？）—— 忽略`);
  else if (r.hui === 404 && r.dsh) candidates.push({ p, hui: 404 });
}

const live = candidates.filter((c) => c.hui === 200);
const stale = candidates.filter((c) => c.hui === 404);

if (live.length) {
  for (const c of live) {
    const body = await withTimeout(2000, async (signal) => {
      const r = await fetch(`http://127.0.0.1:${c.p}/hui-memory/status`, { signal });
      const text = await r.text();
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    });
    if (!body) {
      bad(`端口 ${c.p} 的 /hui-memory/status 返回的不是 JSON`);
      continue;
    }
    ok(`端口 ${c.p} 上插件已加载`);
    info(`版本 ${body.version} · 探针 ${body.dbPath}`);
    info(`空间 ${body.spaces} · Provider ${body.providers} · 单元 ${body.stats?.units} · Soul ${body.soul?.bytes}/${body.soul?.budget} B`);
  }
} else if (stale.length) {
  for (const c of stale) bad(`端口 ${c.p} 有 HTTP 但没有 /hui-memory/* —— 宿主在跑，插件没加载`);
  info('常见原因：① 装完没重启宿主 ② bundle 补丁被改成裸 - id: 行 ③ package.json 的 exports 缺 ./cordis.patch.yml');
} else {
  bad('没找到在跑的 DSH 宿主（试过 --port 或监听表里的端口）');
}

console.log('\n结论：' + (live.length ? '插件活着，去侧栏点「记忆系统」。' : '插件没加载，重启 DSH 后再跑一次这个脚本。'));
