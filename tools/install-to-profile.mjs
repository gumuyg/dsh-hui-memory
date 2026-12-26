/**
 * 将本项目安装进指定 DSH profile。默认仅展示计划，--apply 才执行。
 * node tools/install-to-profile.mjs --profile <profile路径> [--apply]
 * 也可使用 DSH_PROFILE_DIR 指定 profile。不会修改 .hui 记忆库。
 */
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const idx = args.indexOf('--profile');
const profileInput = idx >= 0 ? args[idx + 1] : process.env.DSH_PROFILE_DIR;
if (!profileInput || profileInput.startsWith('--')) {
  console.error('请指定 --profile <DSH profile 路径> 或环境变量 DSH_PROFILE_DIR。默认只预览，加 --apply 执行。');
  process.exit(2);
}
if (args.some((v, i) => v !== '--profile' && v !== '--apply' && !(idx >= 0 && i === idx + 1))) throw new Error('未知参数');
const profile = resolve(profileInput);
const source = fileURLToPath(new URL('../', import.meta.url));
const plugin = 'dsh-hui-memory';
const nm = join(profile, 'node_modules');
const dst = join(nm, plugin);
const profilePkg = join(profile, 'package.json');
if (!existsSync(profilePkg)) throw new Error('指定目录缺少 package.json，不是有效 profile');
const raw = readFileSync(profilePkg, 'utf8');
const pkg = JSON.parse(raw);
const bundles = pkg.dsh?.profile?.bundles;
if (!Array.isArray(bundles)) throw new Error('profile 缺少 dsh.profile.bundles 数组；未修改任何文件');
if (resolve(source) === resolve(dst)) throw new Error('源文件就是目标插件目录；无需安装');
const newPkg = JSON.parse(raw);
if (!newPkg.dsh.profile.bundles.includes(plugin)) newPkg.dsh.profile.bundles.push(plugin);
console.log(`来源：${source}\nprofile：${profile}\n插件：${dst}\n${existsSync(dst) ? '旧插件将保留为备份' : '新安装'}\n${bundles.includes(plugin) ? 'bundle 已存在' : '将追加 bundle'}`);
if (!args.includes('--apply')) { console.log('仅预览；确认 DSH 已退出后，用 --apply 运行。'); process.exit(0); }

const build = spawnSync(process.execPath, [join(source, 'tools', 'build-client.mjs')], { cwd: source, stdio: 'inherit' });
if (build.error || build.status !== 0) throw new Error('构建失败，未修改 profile');
mkdirSync(nm, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 17);
const backup = `${dst}.bak-${stamp}`;
const pkgBackup = `${profilePkg}.bak-${stamp}`;
const stage = mkdtempSync(join(nm, '.hui-install-'));
const pkgTemp = join(profile, `.hui-package-${stamp}.json`);
const need = ['package.json', 'lib/index.js', 'lib/routes.js', 'lib/client.js', 'lib/full-page.html', 'cordis.patch.yml'];
let moved = false, installed = false, profileChanged = false;
try {
  const allowed = ['package.json', 'README.md', 'INSTALL.md', 'cordis.patch.yml', 'lib', 'bin', 'vendor', 'docs', 'locale'];
  for (const file of allowed) {
    const from = join(source, file);
    if (existsSync(from)) cpSync(from, join(stage, file), { recursive: true, filter: f => !lstatSync(f).isSymbolicLink() && !/(?:^|[\\/])(?:\.hui|node_modules|\.git|\.env(?:\..*)?)(?:[\\/]|$)|\.db(?:-wal|-shm)?$|\.bak|\.log$/i.test(f.slice(source.length)) });
  }
  const missing = need.filter(f => !existsSync(join(stage, f)));
  if (missing.length) throw new Error(`安装包缺少：${missing.join(', ')}`);
  const check = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./lib/index.js')"], { cwd: stage, encoding: 'utf8', timeout: 30000 });
  if (check.error || check.status !== 0) throw new Error(`安装包加载失败：${check.stderr || check.error?.message || check.status}`);
  if (readFileSync(profilePkg, 'utf8') !== raw) throw new Error('profile 配置在安装期间变化，请重新运行');
  if (existsSync(dst)) { if (existsSync(backup)) throw new Error('同名备份已存在'); renameSync(dst, backup); moved = true; }
  renameSync(stage, dst); installed = true;
  if (!bundles.includes(plugin)) {
    writeFileSync(pkgBackup, raw, { flag: 'wx' });
    writeFileSync(pkgTemp, JSON.stringify(newPkg, null, 2) + '\n', { flag: 'wx' });
    renameSync(pkgTemp, profilePkg); profileChanged = true;
  }
  console.log(`已安装至 ${dst}。${moved ? `旧版：${backup}。` : ''}请完整重启 DSH。`);
} catch (err) {
  if (profileChanged) { try { writeFileSync(profilePkg, raw); } catch (e) { console.error('配置恢复失败，请使用备份', pkgBackup, e.message); } }
  // 把本次安装的副本移走，保留诊断，不先删原有版本。
  if (installed) { try { renameSync(dst, `${dst}.failed-${stamp}`); } catch (e) { console.error('清理失败，请手工检查', dst, e.message); } }
  if (moved) { try { renameSync(backup, dst); } catch (e) { console.error('旧版仍在', backup, e.message); } }
  throw err;
} finally {
  if (existsSync(stage) && dirname(stage) === nm && basename(stage).startsWith('.hui-install-')) rmSync(stage, { recursive: true, force: true });
  if (existsSync(pkgTemp)) rmSync(pkgTemp, { force: true });
}
