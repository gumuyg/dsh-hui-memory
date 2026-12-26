/**
 * 生成独立的源码审核/安装 ZIP。默认写入本项目 dist/；--out 指定其他目录。
 * 不复制真实记忆库、密钥文件、Git 或依赖，不覆盖已有版本。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, lstatSync } from 'node:fs';
import { dirname, join, resolve, basename, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
if (!(args.length === 0 || (args.length === 2 && args[0] === '--out' && args[1] && !args[1].startsWith('--')))) {
  console.error('用法：node tools/export.mjs [--out 目录]');
  process.exit(2);
}
const outRoot = resolve(outIndex >= 0 ? args[outIndex + 1] : join(root, 'dist'));
const relativeOut = relative(root, outRoot);
if (!relativeOut || (!relativeOut.startsWith('..') && !isAbsolute(relativeOut) && !/^dist(?:[\\/]|$)/.test(relativeOut))) {
  throw new Error('项目内部的输出位置只能是 dist/，避免导出递归包含自身');
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = String(pkg.version);
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error('package.json 版本号无效');
const name = `dsh-hui-memory-${version}`;
mkdirSync(outRoot, { recursive: true });
const zip = join(outRoot, `${name}.zip`);
if (existsSync(zip)) throw new Error(`已存在 ${zip}；请保留旧包或另选 --out 目录`);

const build = spawnSync(process.execPath, [join(root, 'tools', 'build-client.mjs')], { cwd: root, stdio: 'inherit' });
if (build.error || build.status !== 0) throw new Error(`前端构建失败：${build.error?.message || build.status}`);
const stage = mkdtempSync(join(outRoot, '.hui-export-'));
const target = join(stage, name);
const stageZip = join(stage, `${name}.zip`);
const keepFiles = ['package.json', 'README.md', 'INSTALL.md', 'cordis.patch.yml', 'icon.svg'];
const keepDirs = ['lib', 'bin', 'tools', 'locale', 'preview', 'test', 'docs', 'vendor'];
const blocked = /(?:^|[\\/])(?:\.git|\.hui|node_modules|tmp|dist|\.env(?:\..*)?|\.npmrc)(?:[\\/]|$)|(?:\.bak(?:[-.].*)?|\.log|\.db(?:-(?:wal|shm))?|\.sqlite[23]?)$/i;
try {
  mkdirSync(target);
  for (const file of [...keepFiles, ...keepDirs]) {
    const from = join(root, file);
    if (!existsSync(from)) continue;
    cpSync(from, join(target, file), {
      recursive: true,
      filter: (source) => !blocked.test(source.slice(root.length)) && !lstatSync(source).isSymbolicLink()
    });
  }
  for (const must of ['package.json', 'lib/index.js', 'lib/routes.js', 'lib/full-page.html', 'lib/client.js', 'vendor/three.min.js']) {
    if (!existsSync(join(target, must))) throw new Error(`导出缺少 ${must}`);
  }
  const cmd = process.platform === 'win32' ? 'tar.exe' : 'zip';
  const cmdArgs = process.platform === 'win32'
    ? ['-a', '-c', '-f', stageZip, '--options', 'zip:hdrcharset=UTF-8', '-C', stage, name]
    : ['-q', '-r', stageZip, name];
  const result = spawnSync(cmd, cmdArgs, { cwd: stage, stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0 || !existsSync(stageZip)) throw new Error(`ZIP 打包失败，请安装 ${cmd}：${result.error?.message || result.status}`);
  // 目标存在时拒绝，避免覆盖此前的审核包。
  if (existsSync(zip)) throw new Error(`已存在 ${zip}`);
  renameSync(stageZip, zip);
  console.log(`导出：${zip} · ${(statSync(zip).size / 1024 / 1024).toFixed(2)} MB`);
} finally {
  // 只清理本次 mkdtempSync 创建的临时目录，不删除 dist 或旧版本。
  if (dirname(stage) === outRoot && basename(stage).startsWith('.hui-export-')) rmSync(stage, { recursive: true, force: true });
}
