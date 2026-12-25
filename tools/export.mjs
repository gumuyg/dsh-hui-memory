import { readFileSync } from 'node:fs';
import { cpSync, existsSync, mkdirSync, rmSync, statSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const SRC = 'D:/DSH-work/长记忆存储开发/dsh-hui-memory';
const OUTROOT = 'D:/DSH-work/长记忆存储开发/dist';
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const OUT = join(OUTROOT, `dsh-hui-memory-${VERSION}`);

/* 1) 清空目标 */
if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

/* 2) 只拷插件本体（不含 tmp / .hui / node_modules / 备份） */
const FILES = ['package.json', 'README.md', 'INSTALL.md', 'cordis.patch.yml', 'icon.svg'];
const DIRS = ['lib', 'bin', 'tools', 'locale', 'preview', 'test', 'docs', 'vendor'];

for (const f of FILES) {
  const p = join(SRC, f);
  if (existsSync(p)) cpSync(p, join(OUT, f));
}
for (const d of DIRS) {
  const p = join(SRC, d);
  if (!existsSync(p)) continue;
  cpSync(p, join(OUT, d), {
    recursive: true,
    filter: (src) => !/\.bak|node_modules|\.hui\b/.test(src)
  });
}

/* 3) 统计 */
function walk(dir, acc = { files: 0, bytes: 0 }) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else { acc.files += 1; acc.bytes += statSync(p).size; }
  }
  return acc;
}
const { files, bytes } = walk(OUT);
writeFileSync(join(OUTROOT, 'EXPORT-INFO.txt'),
  `dsh-hui-memory v${VERSION}\nfiles=${files}\nbytes=${bytes}\nbuilt=${new Date().toISOString()}\n`, 'utf8');
console.log(`导出到 ${OUT}`);
console.log(`${files} 个文件 · ${(bytes / 1024 / 1024).toFixed(2)} MB`);

/* 4) 打包 zip */
const zip = join(OUTROOT, `dsh-hui-memory-${VERSION}.zip`);
if (existsSync(zip)) rmSync(zip, { force: true });
execSync(`"C:/Windows/System32/tar.exe" -a -c -f "${zip}" -C "${OUTROOT}" "dsh-hui-memory-${VERSION}"`, { stdio: 'inherit' });
console.log(`zip: ${zip} · ${(statSync(zip).size / 1024 / 1024).toFixed(2)} MB`);
