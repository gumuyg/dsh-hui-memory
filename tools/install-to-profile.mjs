// 把 dsh-hui-memory 装进 DSH profile（只复制运行需要的部分 + 注册进 bundles 列表）
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const src = 'D:/DSH-work/长记忆存储开发/dsh-hui-memory';
const dst = 'C:/Users/15196/.dsh/profiles/desktop/node_modules/dsh-hui-memory';
const profile = 'C:/Users/15196/.dsh/profiles/desktop';
const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);

/* 1) 目标目录：已存在就先挪走（备份） */
if (existsSync(dst)) {
  const backup = `${dst}.bak-${stamp}`;
  cpSync(dst, backup, { recursive: true });
  rmSync(dst, { recursive: true, force: true });
  console.log('旧版本已备份 →', backup.replace('C:/Users/15196/.dsh/profiles/desktop/node_modules/', ''));
}
mkdirSync(dst, { recursive: true });

/* 2) 只复制运行需要的：package.json / lib / bin / vendor / docs / locale / README / INSTALL（不再带自绘 icon） */
const keepFiles = ['package.json', 'README.md', 'INSTALL.md', 'cordis.patch.yml'];
const keepDirs = ['lib', 'bin', 'vendor', 'docs', 'locale'];
for (const f of keepFiles) {
  const from = join(src, f);
  if (existsSync(from)) cpSync(from, join(dst, f));
}
for (const d of keepDirs) {
  const from = join(src, d);
  if (existsSync(from)) cpSync(from, join(dst, d), { recursive: true });
}

let bytes = 0;
let files = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full);
    else {
      files += 1;
      bytes += st.size;
    }
  }
};
walk(dst);
console.log(`复制完成：${files} 个文件 / ${(bytes / 1024 / 1024).toFixed(2)} MB`);

/* 3) 注册进 dsh.profile.bundles */
const pkgPath = join(profile, 'package.json');
const raw = readFileSync(pkgPath, 'utf8');
writeFileSync(`${pkgPath}.bak-${stamp}`, raw);
const pkg = JSON.parse(raw);
const bundles = pkg.dsh?.profile?.bundles;
if (!Array.isArray(bundles)) throw new Error('bundles 不是数组，停手');
if (!bundles.includes('dsh-hui-memory')) {
  bundles.push('dsh-hui-memory');
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log('bundles 已追加 dsh-hui-memory，共', bundles.length, '项');
} else {
  console.log('bundles 里已有 dsh-hui-memory');
}
console.log('备份：package.json.bak-' + stamp);
