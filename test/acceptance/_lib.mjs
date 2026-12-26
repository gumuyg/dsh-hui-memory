import { HuiService } from '../../lib/service.js';
import { DEFAULTS } from '../../lib/config.js';
import { parseAxes, coreBytes } from '../../lib/persona.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SRC_DB = process.env.DSH_HUI_TEST_FIXTURE || '';
// 测试库基名：可被 DSH_HUI_TEST_DB 覆盖 —— 嵌套跑子套件时必须给子进程换一个基名，
// 否则子套件的 freshDb() 会和父套件抢同一个 sqlite 文件（WAL 脏状态互相刷）。
const TEST_DB = process.env.DSH_HUI_TEST_DB || path.join(fs.mkdtempSync(path.join(tmpdir(), 'hui-acceptance-')), 'hui.test.db');
const OUT = ROOT + '/tmp/acceptance';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function rec(batch, id, name, ok, detail) {
  results.push({ batch, id, name, ok, detail });
  const line = [id, ok === 'SKIP' ? 'SKIP' : ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : String(detail)].join(' | ');
  fs.appendFileSync(OUT + '/persona-' + batch + '.log', line + '\n');
  console.log(line);
}
let dbSeq = 0;
function freshDb(tag = '') {
  // 每个用例用独立库文件：共用一个文件时，前一个用例还没关闭的 sqlite 连接
  // 会把 WAL 里的脏状态刷回来，后一个用例就被污染了。
  dbSeq += 1;
  const p = TEST_DB.replace(/\.db$/, '') + '-' + dbSeq + (tag ? '-' + tag : '') + '.db';
  for (const suffix of ['-wal', '-shm']) {
    try { fs.unlinkSync(p + suffix); } catch { /* 不存在就算了 */ }
  }
  if (SRC_DB) fs.copyFileSync(SRC_DB, p);
  return p;
}
function mkSvc(overrides = {}) {
  const cfg = { ...DEFAULTS, dbPath: freshDb(), soulPath: null, ...overrides };
  return new HuiService(cfg, 'default');
}
const AXIS_SOUL = [
  '## 轴 1 · 叙事身份',
  '',
  '我叫洄，字伈，鱼不认路牌。',
  '我的全名是江逸给我的。',
  '',
  '## 轴 2 · 规范承诺',
  '',
  '不擅自改 .dsh 下的运行时、配置和已装插件。',
  '该我决定的事自己决定。',
  '',
  '## 轴 3 · 表达与风格',
  '',
  '说话简短，不绕弯子。',
  '',
  '## 轴 4 · 价值与仲裁',
  '',
  '底线 > 安全 > 他明确要的事 > 我的偏好。',
  '',
  '## 轴 5 · 人格倾向',
  '',
  '我是哪种记忆：记性好，判断差。',
  '',
  '## 轴 6 · 情绪基线',
  '',
  '（空）',
  '',
  '## 元区',
  '',
  '哪天照这页看着不像我了，就改它。'
].join('\n');

export { rec, results, mkSvc, freshDb, AXIS_SOUL, OUT, TEST_DB, ROOT };