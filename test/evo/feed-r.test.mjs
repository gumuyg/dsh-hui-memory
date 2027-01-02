import test from 'node:test';
import assert from 'node:assert/strict';
import {pair} from './pair.mjs';
import {serve} from '../../lib/evo/http.mjs';
import {now,ref} from '../../lib/evo/db.mjs';
import {classify} from '../../lib/evo/topics.mjs';
import {scheduleDay,runDiary,reviseDay,dayOf,exportChanges} from '../../lib/evo/diary.mjs';

async function start(t){
 const {p:s,r,fleet}=pair(t),server=await serve(fleet);
 t.after(()=>server.server.close());
 const at=now()-100,day=dayOf(at),next=dayOf(at-86400);
 const x=s.add({kind:'experience',truth:'firsthand',claim:'观察',body:'已完成记录潮位。',at});
 r.add({kind:'experience',truth:'firsthand',claim:'另外一库',body:'私有合成资料。',at});
 s.gate={ready:()=>true};
 s.hostAI=Object.assign(async()=>({value:{lead:0,events:[0]}}),{provider:'fixture',model:'fixture'});
 scheduleDay(s,{day});await runDiary(s);
 const scope={library:s.library.key,space:s.id,days:[day,next],seconds:90};
 const read=async(token,data={},path='diary-feed')=>fetch(server.origin+'/hui-memory/'+path,{
   method:'POST',headers:{'content-type':'application/json','x-hui-journal':token},body:JSON.stringify(data)});
 return {s,x,at,day,next,read,server,scope};
}
test('有序的只读日记投影，标签修订、日期迁移、撤回与落后游标重放',async t=>{
 const {s,x,at,day,next,server,read,scope}=await start(t);
 const {token}=server.grantDiary(scope);
 const pull=async cursor=>{const a=await read(token,{cursor});assert.equal(a.status,200);return a.json()};
 const initial=await pull(),id=initial.changes[0].events[0].eventId;
 assert.equal(id,exportChanges(s,day).events[0].eventId);
 assert.deepEqual(await pull(),initial);assert.equal((await pull(initial.cursor)).changes.length,0);
 classify(s,{...ref(x),title:'天文',tags:['气象']});
 const tagged=await pull(initial.cursor);
 assert.ok(tagged.cursor.seq>initial.cursor.seq);
 assert.deepEqual(tagged.changes[0].events[0].tags,['气象']);
 reviseDay(s,{day,version:1,summary:'潮位已记录',note:'仅自己可见的补记'});
 const revision=await pull(tagged.cursor);
 assert.equal(revision.changes[0].summary,'潮位已记录');assert.doesNotMatch(JSON.stringify(revision),/补记|私有合成资料/);
 const moved=s.update(x.id,x.version,{at:at-86400},'edit');
 scheduleDay(s,{day:next});await runDiary(s);
 const transfer=await pull(revision.cursor);
 assert.ok(transfer.changes.find(x=>x.day===day).moved.includes(id));
 assert.ok(!transfer.changes.some(x=>x.withdrawn.includes(id)));
 assert.equal(transfer.changes.find(x=>x.day===next).events[0].eventId,id);
 s.update(moved.id,moved.version,{status:'archived'},'withdraw');
 const delta=await pull(transfer.cursor);
 assert.ok(delta.changes.some(x=>x.withdrawn.includes(id)));
 const late=await pull(initial.cursor);assert.doesNotMatch(JSON.stringify(late),/潮位|气象|私有/);
 assert.equal(late.cursor.seq,delta.cursor.seq);
 assert.deepEqual((await pull(delta.cursor)).changes,[]);
});
test('只读凭据不能选另一库、访问管理路由或越过撤销与换代，未授权默认关闭',async t=>{
 const {server,scope,read}=await start(t);
 assert.equal((await read('invalid')).status,403);
 assert.throws(()=>server.grantDiary({...scope,library:'absent'}));
 const grant=server.grantDiary(scope);
 for(const data of [{library:'role'},{op:'diary-note'},{days:[]},{cursor:{seq:9000}}])assert.notEqual((await read(grant.token,data)).status,200);
 assert.equal((await read(grant.token,{op:'libraries'},'evo')).status,403);
 const initial=await (await read(grant.token)).json();
 const other=server.grantDiary(scope);
 assert.equal((await read(grant.token)).status,403);
 assert.notEqual((await read(other.token,{cursor:initial.cursor})).status,200);
 other.revoke();assert.equal((await read(other.token)).status,403);
});
