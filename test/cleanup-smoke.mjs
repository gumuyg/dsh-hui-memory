// 清掉冒烟测试写进去的单元（claim 以「冒烟测试单元」开头）
import { openStore } from '../lib/store.js';

const store = openStore('D:/DSH-work/长记忆存储开发/.hui/hui.db');
const rows = store.db.prepare('select id, claim from units where claim like ?').all('冒烟测试单元%');
console.log('found', rows.length, JSON.stringify(rows));
for (const r of rows) store.deleteUnit(r.id);
console.log('units now =', store.stats().units, 'links =', store.stats().links);
store.close();
