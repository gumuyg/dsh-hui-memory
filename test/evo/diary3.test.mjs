import test from 'node:test';
import assert from 'node:assert/strict';
import {Library} from '../../lib/evo/db.mjs';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {api} from '../../lib/evo/api.mjs';
import {approve,serviceOptions,editModel} from '../../lib/evo/models.mjs';
import {history,exportDay,exportChanges,reviseDay,runDiary,dayOf,scheduleDay} from '../../lib/evo/diary.mjs';
function fixture(t){
 const lib=new Library(mkdtempSync(join(tmpdir(),'days-')));lib.key='local-id';
 t.after(()=>lib.close());const s=lib.space();s.gate={ready:()=>true};
 s.hostAI=Object.assign(async()=>({value:{events:[0],lead:0}}),{model:'demo',provider:'fixture'});
 return s;
}
test('日记编辑不改变事件身份，撤回只保留版本、失效状态与撤回标识',async t=>{
 const s=fixture(t),x=s.add({kind:'experience',claim:'刻版',truth:'firsthand',body:'我已完成刻版。'});
 const day=dayOf(x.at);scheduleDay(s,{day});await runDiary(s);
 const e=exportDay(s,day).events[0];assert.ok(e.eventId);
 reviseDay(s,{day,version:1,note:'自己的说明',summary:'刻版结束'});
 assert.equal(exportDay(s,day).events[0].eventId,e.eventId);
 const h=history(s,{day});assert.equal(h.versions.length,2);assert.equal(h.versions[0].summary,'刻版结束');
 assert.equal(h.versions[1].summary,x.body);
 await assert.rejects(api(s.library,'diary-history',{day}),/审核台/);
 s.update(x.id,x.version,{status:'archived'},'withdraw');
 const v=exportChanges(s,day);
 assert.equal(v.withdrawn[0],e.eventId);
 assert.doesNotMatch(JSON.stringify([history(s,{day}),v]),/刻版|自己的说明/);
 assert.throws(()=>exportDay(s,day));
});
test('服务目录管理仅返回被批准的模型和用途，不返回路径、引用或凭据',t=>{
 const s=fixture(t);
 const e={library:s.library.key,id:'green',label:'测试服务',url:'https://example.com/v1/generate',reference:'HUI_KEY_FIXTURE',models:['m1'],roles:['extract']};
 approve(s.library,[e,{...e,id:'other',library:'else'}]);
 const r=serviceOptions(s);
 assert.equal(r.length,1);assert.equal(r[0].label,'测试服务');
 assert.doesNotMatch(JSON.stringify(r),/v1|HUI_KEY|other/);
 assert.throws(()=>approve(s.library,[{...e,url:'https://example.com?secret=123'}]));
 assert.throws(()=>approve(s.library,[{...e,label:'Bearer SYNTHETIC'}]));
 assert.throws(()=>editModel(s,{id:'x',provider:'green',kind:'api',model:'m1',roles:['extract'],name:'Bearer SYNTHETIC',context:8192,enabled:true}));
});
