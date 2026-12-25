#!/usr/bin/env node
/* 把 lib/ui/*.js + vendor/three.min.js 拼成 lib/client.js（浏览器 ModuleLoader 格式）。
 * 用法：node tools/build-client.mjs [--min]
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const uiDir = join(root, 'lib', 'ui');

const threeSrc = readFileSync(join(root, 'vendor', 'three.min.js'), 'utf8').trim();

const parts = readdirSync(uiDir)
  .filter((f) => f.endsWith('.js') && /^\d\d-/.test(f))
  .sort();

const chunks = [];
for (const f of parts) {
  chunks.push(`/* ===== ${f} ===== */\n${readFileSync(join(uiDir, f), 'utf8')}`);
}

const out = `/* dsh-hui-memory · client bundle（由 tools/build-client.mjs 生成，不要手改）
 * 组成：vendor/three.min.js + lib/ui/${parts.join(' + lib/ui/')}
 */
window.__ModuleLoader__.load({
  id: 'dsh-hui-memory',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var React = null;
    try { React = require('react'); } catch (err) { React = null; }

    /* three.js r149（UMD）包成局部变量，避免污染 window */
    var THREE = (function () {
      var module = { exports: {} };
      var exports = module.exports;
${threeSrc}
      return module.exports;
    })();

${chunks.join('\n\n')}

    return module.exports;
  }
});
`;

const target = join(root, 'lib', 'client.js');
writeFileSync(target, out);
console.log(`wrote ${target} · ${(out.length / 1024).toFixed(1)} KB · parts=${parts.length}`);
