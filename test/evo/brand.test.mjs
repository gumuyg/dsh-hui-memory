import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('潮汐沿用原包名、宿主槽位与工作台路径',()=>{
  const read=file=>readFileSync(new URL('../../'+file,import.meta.url),'utf8');
  const pkg=JSON.parse(read('package.json'));
  let bundle;
  vm.runInNewContext(read('lib/evo/client.js'),{window:{__ModuleLoader__:{load:b=>{bundle=b}}}});
  const panel=bundle.factory(()=>null),slots=[];
  panel.apply({slots:{register:x=>slots.push(x)}});
  const entry=slots.find(x=>x.name==='sidebar.panellist');
  assert.equal(pkg.name,'dsh-hui-memory');
  assert.equal(bundle.id,pkg.name);
  assert.equal(panel.name,'hui-memory');
  assert.equal(entry.id,panel.name);
  assert.equal(entry.label(),'潮汐');
  const page=read('lib/evo/panel.html');
  assert.ok(page.includes('/hui-memory/client.js'));
  assert.ok(page.includes('<title>潮汐</title>'));
  assert.equal(JSON.parse(read('locale/zh.json')).meta.title,'潮汐');
});
