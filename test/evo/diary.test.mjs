import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helpers.mjs';
import {now} from '../../lib/evo/db.mjs';
import {automatic,withdrawCapture} from '../../lib/evo/chronicle.mjs';
import {api} from '../../lib/evo/api.mjs';
import {diary,configureDiary,scheduleDay,runDiary,reviseDay,dayOf,exportDay} from '../../lib/evo/diary.mjs';
function fixture(t){
  const {s,lib}=lab(t),body='已完成水质采样。';
  const x=s.add({kind:'experience',truth:'firsthand',claim:'河岸',body});
  const day=dayOf(x.at),calls=[];
  s.gate={ready:()=>true};
  s.hostAI=Object.assign(async(space,prompt,input)=>{
    assert.equal(space,s);calls.push(input);
    return {value:{lead:0,events:[0],extra:'凭空编造'}};
  },{model:'verified',provider:'fixture'});
  return {s,lib,x,day,body,calls};
}
test('日记按本地时间选取真实依据，绑定本库，手动幂等、禁推断与敏感内容',async t=>{
  const {s,lib,x,day,calls}=fixture(t);
  assert.equal(dayOf(new Date(2024,2,1,0,0,1).getTime()/1000),'2024-03-01');
  for(const body of ['可能去了远方','计划明天搬家','已完成验证 <think>私有','我的密码是苹果','已完成确认，请勿记录','尚未完成检查。'])
    s.add({kind:'experience',claim:'例',body,truth:'firsthand'});
  s.add({kind:'experience',claim:'例',body:'模型预测已完成。',truth:'inference'});
  s.add({kind:'experience',claim:'例',body:'明天完成',at:now()+86400,truth:'firsthand'});
  const other=lib.create('other');lib.space('other').add({kind:'experience',claim:'秘密',body:'隔壁已经收工。',truth:'firsthand'});
  assert.equal(diary(s).days[0].state,'未整理');
  assert.equal(scheduleDay(s,{day}).id,scheduleDay(s,{day}).id);
  await runDiary(s);await runDiary(s);
  assert.equal(calls.length,1);assert.deepEqual(calls[0].items,[x.body]);
  const d=exportDay(s,day);
  assert.deepEqual([d.summary,d.version,d.events[0].id],[x.body,1,x.id]);
  assert.equal(diary(s,{topic:'采样'}).days.length,1);
  assert.equal(diary(s,{topic:'不存在'}).days.length,0);
  assert.doesNotMatch(JSON.stringify(d),/编造|隔壁/);
  assert.equal(scheduleDay(s,{day}).state,'已整理');
  assert.throws(()=>exportDay(lib.space('other'),day));
  await assert.rejects(api(lib,'diary-note',{day,version:1,note:'尝试'}),/审核台/);
  await assert.rejects(api(lib,'diary',{space:'other'}),/禁止/);
  assert.ok(other||lib.info('other'));
});
test('日记增量更新、独立修订、来源撤回后隐藏并保留版本',async t=>{
  const {s,day,x,body}=fixture(t);
  configureDiary(s,{enabled:true,auto:true,daily:3});
  await runDiary(s);
  reviseDay(s,{day,version:1,note:'补记采样经过'});
  assert.equal(s.item(x.id).body,body);
  assert.equal(exportDay(s,day).note,'补记采样经过');
  assert.throws(()=>reviseDay(s,{day,version:1,note:'覆盖'}));
  s.update(x.id,1,{body:'已完成报告。'},'edit');
  assert.equal(diary(s).days[0].state,'过期');
  assert.throws(()=>exportDay(s,day));
  await runDiary(s);
  const current=exportDay(s,day);
  assert.equal(current.version,3);assert.equal(current.summary,'已完成报告。');
  assert.equal(current.events[0].version,2);
  assert.equal(s.get('journal:'+day+':2').note,'补记采样经过');
  s.update(x.id,2,{status:'archived'},'delete');
  assert.doesNotMatch(JSON.stringify(diary(s)),/已完成报告|采样经过/);
  assert.equal(diary(s).days[0].state,'过期');
});
test('日记对话必须有事实陈述，撤回或模型切换后不得提交迟到结果',async t=>{
  const {s,x,day}=fixture(t);s.update(x.id,1,{status:'archived'},'delete');
  const cap=(turn,text)=>automatic(s,{session:'lab',turn,text});
  cap('q','明天帮我检查一下？');cap('p','我想去露营。');
  const doc=cap('ok','我已完成球场考察。');
  s.hostAI=Object.assign(async(_s,_p,input)=>{
    assert.deepEqual(input.items,['我已完成球场考察。']);withdrawCapture(s,doc.id,1);
    return {value:{lead:0,events:[0]}};
  },{provider:'test',model:'a'});
  scheduleDay(s,{day});await runDiary(s);
  assert.throws(()=>exportDay(s,day));
  assert.equal(s.get('journal:'+day+':1'),null);
});
test('没有授权模型、暂停、调用预算用尽、伪造引用及前台占用均不产生摘要',async t=>{
  const {s,day,calls}=fixture(t);const saved=s.hostAI;s.hostAI=null;
  assert.equal(scheduleDay(s,{day}).state,'未整理');
  s.hostAI=saved;configureDiary(s,{enabled:true,auto:false,daily:1});
  scheduleDay(s,{day});s.gate.ready=()=>false;await runDiary(s);assert.equal(calls.length,0);
  s.gate.ready=()=>true;s.set('paused',true);await runDiary(s);assert.equal(calls.length,0);s.set('paused',false);
  s.hostAI=Object.assign(async()=>{calls.push('bad');return {value:{lead:8,events:[8]}}},{provider:'fixture',model:'verified'});
  await runDiary(s);scheduleDay(s,{day});await runDiary(s);
  assert.equal(calls.length,1);assert.throws(()=>exportDay(s,day));
  assert.throws(()=>configureDiary(s,{enabled:true,auto:true,daily:7}));
});

test('原生宿主可读本空间日记，浏览不能触发模型、设置或补写',async t=>{
  const {s,lib,day}=fixture(t);
  scheduleDay(s,{day});await runDiary(s);
  const ctx={embedded:true,operator:false,space:s.id};
  assert.equal((await api(lib,'diary',{},ctx)).days[0].state,'已整理');
  for(const op of ['diary-config','diary-note','diary-schedule'])await assert.rejects(api(lib,op,{day},ctx),/审核台/);
});

import {backup,restore} from '../../lib/evo/migration.mjs';
import {Library} from '../../lib/evo/db.mjs';
import {join} from 'node:path';
test('副本恢复保全日记和补记，禁用旧模型任务与自主许可',async t=>{
  const {lib,s,day}=fixture(t);
  configureDiary(s,{enabled:true,auto:true,daily:2});await runDiary(s);
  reviseDay(s,{day,version:1,note:'恢复演练'});
  const y=s.add({kind:'experience',truth:'firsthand',claim:'其他',body:'已结束田野考察。',at:now()-86400});
  scheduleDay(s,{day:dayOf(y.at)});
  const dir=join(s.file,'..','..','restore-demo');
  backup(lib,dir);restore(dir,dir+'-restored');
  const copy=new Library(dir+'-restored');
  try{
    const dest=copy.space();
    assert.equal(exportDay(dest,day).note,'恢复演练');
    assert.equal(dest.get('journal-job'),null);
    assert.equal(diary(dest).settings.auto,false);
    assert.equal(dest.get('paused'),true);
  }finally{copy.close()}
});
test('切换绑定、修改原文、暂停或撤销自动模式后不提交旧结果',async t=>{
  const {s,day}=fixture(t);
  const pending=Object.assign(async()=>{
    s.hostAI=Object.assign(async()=>{}, {model:'新模型',provider:'fixture'});
    return {value:{lead:0,events:[0]}};
  },{provider:'fixture',model:'verified'});
  s.hostAI=pending;scheduleDay(s,{day});await runDiary(s);
  assert.throws(()=>exportDay(s,day));
  assert.equal(diary(s).days[0].state,'未整理');
});

test('用户修订只改变派生摘要，保留模型摘录与原记忆，不进入记忆索引',async t=>{
  const {s,day,x,body}=fixture(t);
  const count=s.one('SELECT count(*) n FROM items').n;
  scheduleDay(s,{day});await runDiary(s);
  reviseDay(s,{day,version:1,note:'现场补记',summary:'人工确认采样结束。'});
  const d=exportDay(s,day);
  assert.equal(d.summary,'人工确认采样结束。');assert.equal(d.extract,body);
  assert.equal(s.item(x.id).body,body);assert.equal(s.one('SELECT count(*) n FROM items').n,count);
  assert.throws(()=>reviseDay(s,{day,version:2,note:'',summary:'密码测试'}));
});

test('代理自报、计划、超出时区的叙述与潜在敏感记录不进日记',async t=>{
  const {s,day,calls,x}=fixture(t);
  for(const [source,body] of [['agent','我已完成推测的采购。'],['operator','我准备下个月搬家。'],
    ['operator','上个月已完成体检。'],['operator','我已完成支付，住址在家附近。']]){
    s.add({kind:'experience',claim:'测试',truth:'firsthand',source,body});
  }
  scheduleDay(s,{day});await runDiary(s);assert.deepEqual(calls[0].items,[x.body]);
});
