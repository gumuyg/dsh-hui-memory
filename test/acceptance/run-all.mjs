/* 人格模块验收总跑：逐个套件跑，汇总 PASS/FAIL */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 套件名：suite-<主题>.mjs，主题可单字母或多字母（资料模块 suite-doc.mjs、反思模块 suite-reflect.mjs）
const suites = fs.readdirSync(HERE).filter((f) => /^suite-[a-z][a-z0-9]*(-[a-z0-9]+)?\.mjs$/.test(f)).sort();
const tally = {};
let pass = 0;
let fail = 0;
let skip = 0;
let crashed = 0;
const details = [];

for (const s of suites) {
  const r = spawnSync(process.execPath, [path.join(HERE, s)], { encoding: 'utf8' });
  for (const line of String(r.stdout || '').split('\n').filter(Boolean)) {
    const p = line.split(' | ');
    const id = p[0];
    if (!id || !/^V-/.test(id)) continue;
    tally[id] = tally[id] || { pass: 0, fail: 0 };
    if (p[1] === 'PASS') { tally[id].pass += 1; pass += 1; }
    else if (p[1] === 'SKIP') { tally[id].skip = (tally[id].skip || 0) + 1; skip += 1; details.push({suite:s,id,result:'SKIP',detail:p.slice(2).join(' | ')}); }
    else { tally[id].fail += 1; fail += 1; details.push({suite:s,id,result:'FAIL',detail:p.slice(2).join(' | ')}); }
  }
  if (r.status !== 0) {
    crashed++;
    console.log('suite crashed: ' + s);
    console.log(String(r.stderr || '').slice(0, 800));
  }
}

const bad = Object.entries(tally).filter(([, v]) => v.fail > 0);
console.log('---');
console.log('ids=' + Object.keys(tally).length + ' pass=' + pass + ' fail=' + fail + ' skip=' + skip + ' crashed=' + crashed);
for (const [id, v] of bad) console.log('FAIL ' + id + ' ' + JSON.stringify(v));
for (const d of details) console.log('DETAIL ' + JSON.stringify(d));
process.exit(bad.length || crashed ? 1 : 0);
