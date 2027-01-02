import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,readdirSync,linkSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {pair} from './pair.mjs';
import {Fleet,catalog} from '../../lib/evo/fleet.mjs';
import {rotate,importPair,recover} from '../../lib/evo/group.mjs';
import {journalAccess} from '../../lib/evo/diary-feed.mjs';
import {classify} from '../../lib/evo/topics.mjs';
import {hash,ref,now} from '../../lib/evo/db.mjs';
import {scheduleDay,runDiary,dayOf,reviseDay} from '../../lib/evo/diary.mjs';

async function write(s,day){
 s.gate={ready:()=>true};
 s.hostAI=Object.assign(async()=>({value:{lead:0,events:[0]}}),{provider:'fixture',model:'fixture'});
 scheduleDay(s,{day});await runDiary(s);
}
async function setup(t){
 const {p:s,r,root,fleet}=pair(t);
 const at=now()-120,day=dayOf(at),yesterday=dayOf(at-86400);
 const x=s.add({at,claim:'观察',kind:'experience',truth:'firsthand',body:'已完成河道标记。'});
 r.add({...x,body:'另一独立库记录。'});
 await write(s,day);
 const scope={library:'project',space:s.id,days:[day,yesterday],seconds:300};
 return {root,fleet,s,at,day,yesterday,x,scope,api:journalAccess(fleet)};
}
test('日记两端分别授权和撤销，重启后显式接续，标签单改与摘要更新都有顺序',async t=>{
 const {api,s,x,scope,fleet,day,root}=await setup(t);
 const phone=api.grant({...scope,device:'mobile'}),pc=api.grant({...scope,device:'desktop'});
 const before=s.one('SELECT total_changes() n').n;
 const a=api.read(phone.token,{}),b=api.read(pc.token,{});
 assert.equal(before,s.one('SELECT total_changes() n').n);
 assert.deepEqual(a.changes,b.changes);
 const initial=a.changes[0];
 assert.equal(initial.events[0].eventId,hash(['hui.diary.v1','project',s.id,x.id]));
 assert.equal(initial.version,initial.revision);
 assert.throws(()=>api.read(phone.token,{cursor:b.cursor}));
 classify(s,{...ref(x),title:'水文',tags:['岸线']});
 const delta=api.read(pc.token,{cursor:b.cursor});
 assert.ok(delta.changes[0].revision>initial.revision);
 assert.deepEqual(delta.changes[0].events[0].topics,['水文','岸线']);
 reviseDay(s,{day,version:1,summary:'已标注',note:'私人补记'});
 const newer=api.read(pc.token,{cursor:delta.cursor});
 phone.revoke();assert.equal(api.accept(phone.token),false);
 assert.deepEqual(api.read(pc.token,{cursor:newer.cursor}).changes,[]);
 api.close();
 const restarted=journalAccess(fleet);
 assert.equal(restarted.accept(pc.token),false);
 for(const patch of [{device:'other'},{library:'role'},{days:[day]},{checkpoint:{...a.cursor,seq:9999}}]){
  assert.throws(()=>restarted.grant({...scope,device:'mobile',checkpoint:a.cursor,...patch}));
 }
 assert.equal(readdirSync(root).filter(v=>/^journal-.*\.db$/.test(v)).length,1);
 const resumed=restarted.grant({...scope,device:'mobile',checkpoint:a.cursor});
 assert.throws(()=>restarted.read(resumed.token,{cursor:a.cursor}));
 const latest=restarted.read(resumed.token,{cursor:resumed.cursor});
 assert.equal(latest.cursor.seq,newer.cursor.seq);
 assert.equal(latest.changes[0].summary,'已标注');
 assert.deepEqual(latest.changes,newer.changes);
 assert.deepEqual(restarted.read(resumed.token,{cursor:latest.cursor}).changes,[]);
 assert.doesNotMatch(JSON.stringify(latest),/私人补记|另一独立库/);
 const journal=readdirSync(root).find(v=>/^journal-.*\.db$/.test(v));
 assert.doesNotMatch(readFileSync(join(root,journal),'utf8'),/已标注|河道标记|私人补记|岸线/);
 restarted.close();
});
test('日期变更时旧日期不披露目标，下一代继续撤回，回滚后旧增量不能复活',async t=>{
 const {api,s,root,x,day,yesterday,scope,fleet}=await setup(t);
 const grant=api.grant(scope),start=api.read(grant.token,{}),id=start.changes[0].events[0].eventId;
 const m=s.update(x.id,x.version,{at:x.at-86400},'edit');
 await write(s,yesterday);
 const shift=api.read(grant.token,{cursor:start.cursor});
 assert.ok(shift.changes.find(v=>v.day===day).moved.includes(id));
 assert.equal(shift.changes.find(v=>v.day===yesterday).events[0].eventId,id);
 const one=api.grant({...scope,device:'phone',days:[day]});
 assert.doesNotMatch(JSON.stringify(api.read(one.token,{})),new RegExp(yesterday+'|河道标记'));
 fleet.close();assert.throws(()=>api.read(grant.token,{}));api.close();
 const {generation}=rotate(root,'switch');
 const dir=join(root,'backups',generation),manifest=JSON.parse(readFileSync(join(dir,'group.json')));
 assert.equal(Object.keys(manifest.journals).length,1);
 for(const [name,checksum] of Object.entries(manifest.journals))assert.equal(createHash('sha256').update(readFileSync(join(dir,name))).digest('hex'),checksum);
 const f=new Fleet(root),reader=journalAccess(f);
 let after;
 try{
  const space=f.select('project').space();
  const g=reader.grant({...scope,checkpoint:shift.cursor});
  const archived=space.update(m.id,m.version,{status:'archived'},'withdraw');
  const delta=reader.read(g.token,{cursor:g.cursor});after=delta.cursor;
  assert.ok(after.seq>shift.cursor.seq);
  assert.ok(delta.changes.some(v=>v.withdrawn.includes(id)));
  space.update(m.id,archived.version,{status:'active'},'restore');
  await write(space,yesterday);
 }finally{reader.close();f.close()}
 rotate(root,'rollback');
 const f2=new Fleet(root),r=journalAccess(f2);
 try{
  const g2=r.grant({...scope,checkpoint:start.cursor}),late=r.read(g2.token,{cursor:g2.cursor});
  assert.ok(late.cursor.seq>=after.seq);
  assert.ok(late.changes.some(v=>v.withdrawn.includes(id)));
  assert.doesNotMatch(JSON.stringify(late),/河道标记/);
  assert.deepEqual(r.read(g2.token,{cursor:late.cursor}).changes,[]);
 }finally{r.close();f2.close()}
});
test('离线期间归档并恢复也保留墓碑，元数据文件出现硬链接则拒绝',async t=>{
 const {api,s,root,x,day,scope}=await setup(t);
 const g=api.grant(scope),a=api.read(g.token,{});
 s.update(x.id,1,{status:'archived'},'withdraw');s.update(x.id,2,{status:'active'},'restore');
 await write(s,day);
 const late=api.read(g.token,{cursor:a.cursor});
 assert.doesNotMatch(JSON.stringify(late),/河道标记/);
 assert.deepEqual(late.changes[0].withdrawn,[a.changes[0].events[0].eventId]);
 const journal=readdirSync(root).find(v=>/^journal-.*\.db$/.test(v));
 linkSync(join(root,journal),join(root,'extra'));
 assert.throws(()=>api.read(g.token,{}));api.close();
});

test('离线平行库导入携带原水位和撤回，不继承原设备访问',async t=>{
 const {api,s,root,x,scope,fleet}=await setup(t);
 const g=api.grant(scope),a=api.read(g.token,{});
 s.update(x.id,1,{status:'archived'},'withdraw');
 const latest=api.read(g.token,{cursor:a.cursor});
 api.close();fleet.close();
 const source=join(root,catalog(root).generation),copy=join(root,'copy');
 for(const name of readdirSync(root).filter(x=>x.startsWith('journal-')))copyFileSync(join(root,name),join(source,name));
 importPair(source,copy);
 const next=new Fleet(copy),reader=journalAccess(next);
 try{
  assert.equal(reader.accept(g.token),false);
  const fresh=reader.grant({...scope,checkpoint:a.cursor});
  const replay=reader.read(fresh.token,{cursor:fresh.cursor});
  assert.deepEqual(replay.changes,latest.changes);
  assert.equal(replay.cursor.seq,latest.cursor.seq);
 }finally{reader.close();next.close()}
});

test('换代中断后缺失日记侧库时拒绝 recover，归还侧库后恢复并按原水位无重复续传',async t=>{
 const {api,root,scope,fleet}=await setup(t);
 const g=api.grant(scope),start=api.read(g.token,{});
 api.close();fleet.close();
 const journal=readdirSync(root).find(v=>/^journal-.*\.db$/.test(v));
 assert.ok(journal);
 for(const mode of ['switch','rollback']){
  const prev=catalog(root).generation;
  assert.throws(()=>rotate(root,mode,()=>{throw Error('模拟中断')}),/模拟中断/);
  const away=join(root,'away-'+journal);
  renameSync(join(root,journal),away);
  assert.throws(()=>recover(root),/缺少配套日记索引/);
  assert.throws(()=>catalog(root),/正在恢复/);
  assert.equal(JSON.parse(readFileSync(join(root,'hub.json'),'utf8')).phase,'staging');
  renameSync(away,join(root,journal));
  const res=recover(root);
  assert.equal(res.recovered,true);
  assert.equal(catalog(root).generation,prev);
  assert.equal(catalog(root).phase,'ready');
  const f=new Fleet(root),r=journalAccess(f);
  try{
   const resumed=r.grant({...scope,checkpoint:start.cursor});
   assert.deepEqual(r.read(resumed.token,{cursor:resumed.cursor}).changes,[]);
  }finally{r.close();f.close()}
 }
});
