// 回退 dsh-hui-memory 到某个已安装版本（不联网、不重装）
//
// 用法：
//   node tools/rollback-install.mjs --list              列出所有可用备份与 dist 版本
//   node tools/rollback-install.mjs --to <名字>          回退到指定备份或 dist 版本
//   node tools/rollback-install.mjs --to latest-backup   回退到最近一次安装前备份
//   node tools/rollback-install.mjs --to dist:0.2.1      回退到 dist/dsh-hui-memory-0.2.1
//
// 做的事：
//   1. 把 profile 里当前的插件目录 **重命名** 成 dsh-hui-memory.bak-<时间戳>-prerollback（不删，可撤回这次回退）
//   2. 把目标版本复制成新的 dsh-hui-memory
//   3. 校验关键文件齐 + lib/index.js 能 import
//   4. 确保 profile/package.json 的 bundles 列表里有 dsh-hui-memory
//
// 不动：.hui 记忆库、profile 里其它插件、bundles 的其余条目。
// 注意：回退后需要重启 DSH 才生效（宿主已把旧模块读进内存）。

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, mkdtempSync, lstatSync } from 'node:fs';
import { dirname, join, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

// Windows 上不能删除/重命名「自己的当前工作目录」——先记录再挪出去。
const originalCwd = process.cwd();
try { process.chdir(tmpdir()); } catch {}

const HERE = dirname(fileURLToPath(import.meta.url));
const profileIdx = process.argv.indexOf('--profile');
const inferred = resolve(HERE, '..', '..', '..');
const PROFILE = resolve((profileIdx >= 0 && process.argv[profileIdx + 1]) || process.env.DSH_PROFILE_DIR || (basename(dirname(resolve(HERE, '..'))) === 'node_modules' ? inferred : originalCwd));
const NM = join(PROFILE, 'node_modules');
const PLUGIN = 'dsh-hui-memory';
const DST = join(NM, PLUGIN);

const distIdx = process.argv.indexOf('--dist');
const DIST_CANDIDATES = [
  (distIdx >= 0 && process.argv[distIdx + 1]) || process.env.HUI_DIST_DIR || resolve(HERE, '..', 'dist'),
  resolve(HERE, '..', '..', 'dist'),
].map(d => resolve(d));
const DIST = DIST_CANDIDATES.find((d) => existsSync(d)) || DIST_CANDIDATES[0];

const stamp = () => new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 17);
const die = (m) => { console.error('✗ ' + m); process.exit(1); };
const ok = (m) => console.log('  ✓ ' + m);
const info = (m) => console.log('  · ' + m);

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function backups() {
  if (!existsSync(NM)) return [];
  return readdirSync(NM)
    .filter((n) => n.startsWith(PLUGIN + '.bak-'))
    .map((n) => ({ name: n, path: join(NM, n), mtime: statSync(join(NM, n)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

function distVersions() {
  if (!existsSync(DIST)) return [];
  return readdirSync(DIST)
    .filter((n) => n.startsWith(PLUGIN + '-') && !n.endsWith('.zip'))
    .map((n) => ({ name: n, path: join(DIST, n), version: n.slice(PLUGIN.length + 1) }))
    .sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }));
}

function list() {
  console.log('profile：' + PROFILE);
  console.log('当前安装：' + DST + (existsSync(DST) ? '' : '（不存在）'));
  if (existsSync(join(DST, 'package.json'))) {
    info('版本 ' + JSON.parse(readFileSync(join(DST, 'package.json'), 'utf8')).version);
  }
  const bs = backups();
  console.log('\n备份（回退用，新的在前）：');
  if (!bs.length) console.log('  （没有）');
  for (const b of bs) console.log('  ' + b.name + '   ' + new Date(b.mtime).toISOString());
  const ds = distVersions();
  console.log('\ndist 版本（可重装）：  ' + DIST);
  if (!ds.length) console.log('  （没有）');
  for (const d of ds) console.log('  ' + d.version + '  →  --to dist:' + d.version);
}

function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (name === 'node_modules' || name === 'tmp' || name === '.hui' || name === '.git' || name.includes('.bak')) continue;
    const src = join(from, name);
    const st = lstatSync(src);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) copyTree(src, join(to, name));
    else cpSync(src, join(to, name));
  }
}

function verify(dir) {
  const need = ['package.json', 'lib/index.js', 'lib/routes.js', 'lib/client.js', 'lib/full-page.html', 'cordis.patch.yml'];
  const miss = need.filter((f) => !existsSync(join(dir, f)));
  if (miss.length) throw new Error('回退候选缺文件：' + miss.join(', '));
  ok('关键文件齐（' + need.length + ' 项）');
  try {
    execFileSync(process.execPath, ['-e', "import('./lib/index.js').then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1)})"], { cwd: dir, stdio: 'pipe', timeout: 60000 });
    ok('lib/index.js 能 import');
  } catch (e) {
    throw new Error('lib/index.js import 失败：' + String(e.stderr || e.message).split('\n')[0]);
  }
  const v = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
  ok('版本 ' + v);
  return v;
}

function rollbackTo(target) {
  if (!existsSync(DST)) die('当前没有安装：' + DST);

  let src = null;
  if (target === 'latest-backup') {
    const b = backups()[0];
    if (!b) die('没有备份可用');
    src = b.path;
  } else if (target.startsWith('dist:')) {
    const version = target.slice(5);
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) die('dist 版本号格式无效');
    const p = join(DIST, PLUGIN + '-' + version);
    if (!existsSync(p)) die('没有这个 dist 版本：' + p);
    src = p;
  } else {
    const b = backups().find((x) => x.name === target || x.name === PLUGIN + '.bak-' + target);
    if (!b) die('找不到备份：' + target + '（用 --list 看有哪些）');
    src = b.path;
  }

  // 先校验来源完整，再动目标目录——避免把好的换成坏的
  const srcNeed = ['package.json', 'lib/index.js', 'lib/routes.js', 'lib/client.js', 'lib/full-page.html', 'cordis.patch.yml'];
  const srcMiss = srcNeed.filter((f) => !existsSync(join(src, f)));
  if (srcMiss.length) die('来源不完整，缺：' + srcMiss.join(', ') + ' → ' + src);
  const profilePkg = join(PROFILE, 'package.json');
  if (!existsSync(profilePkg)) die('找不到指定 profile 的 package.json');
  const raw = readFileSync(profilePkg, 'utf8');
  const pkg = JSON.parse(raw);
  if (!Array.isArray(pkg.dsh?.profile?.bundles)) die('profile 缺少 bundles 数组，未更改安装');
  verify(src);
  ok('来源校验通过：' + basename(src));

  // 先将候选复制到同一文件系统上的临时目录并校验；只有候选可加载才交换。
  const aside = DST + '.bak-' + stamp() + '-prerollback';
  if (existsSync(aside)) die('同名备份已存在');
  const stage = mkdtempSync(join(NM, '.hui-rollback-'));
  let moved = false;
  let v;
  try {
    copyTree(src, stage);
    v = verify(stage);
    if (readFileSync(profilePkg, 'utf8') !== raw) throw new Error('profile 配置已变化，请重新执行');
    renameSync(DST, aside);
    moved = true;
    renameSync(stage, DST);
    ok('当前版本已备份：' + basename(aside));
    ok('候选版本已校验并安装：' + basename(src));
  } catch (e) {
    if (moved && !existsSync(DST)) {
      try { renameSync(aside, DST); } catch (restoreError) { console.error('恢复失败，旧版仍在：' + aside, restoreError.message); }
    }
    throw e;
  } finally {
    if (existsSync(stage) && dirname(stage) === NM && basename(stage).startsWith('.hui-rollback-')) rmSync(stage, { recursive: true, force: true });
  }

  const bundles = pkg.dsh.profile.bundles;
  if (!bundles.includes(PLUGIN)) {
    bundles.push(PLUGIN);
    pkg.dsh = pkg.dsh || {};
    pkg.dsh.profile = pkg.dsh.profile || {};
    pkg.dsh.profile.bundles = bundles;
    writeFileSync(profilePkg + '.bak-' + stamp(), raw);
    writeFileSync(profilePkg, JSON.stringify(pkg, null, 2) + '\n');
    ok('bundles 里补回 ' + PLUGIN);
  } else {
    ok('bundles 已含 ' + PLUGIN + '（无需改动）');
  }

  console.log('\n回退完成 → v' + v);
  console.log('⚠ 需要重启 DSH 才会加载回退后的代码。');
  console.log('   撤回这次回退：node tools/rollback-install.mjs --to ' + basename(aside));
}

if (process.argv.includes('--list') || process.argv.length <= 2) list();
else {
  const to = arg('to');
  if (!to) die('缺 --to（用 --list 看可选项）');
  try { rollbackTo(to); } catch (e) { die(e.message); }
}
