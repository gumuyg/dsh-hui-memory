import {DatabaseSync} from 'node:sqlite';
import {join,resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {hash,requireOk} from './db.mjs';

const parse=text=>{try{return JSON.parse(text)||{}}catch{return {}}};
const pathKey=x=>process.platform==='win32'?resolve(x).toLowerCase():resolve(x);
const history='legacy-history.sqlite';

// 关联依据只使用结构化字段和来源库内精确编号。相似标题、写入先后和当前工作区不构成归属。
export function receiptResolver({workspace,sessions=[],spaces,units,documents,loops,sessionSpaces=new Map()}){
  const source=workspace&&pathKey(workspace);
  const headers=new Map();
  for(const {id,cwd} of sessions)if(id&&cwd){
    if(!headers.has(id))headers.set(id,new Set());
    headers.get(id).add(pathKey(cwd));
  }
  return r=>{
    const after=parse(r.after_json),before=parse(r.before_json);
    const ids=new Set(),evidence=[],issues=[];
    let missing=false;
    function use(label,id){
      if(!id||!spaces.has(id)){missing=true;return}
      ids.add(id);evidence.push(label);
    }
    function unit(id){
      const x=units.get(id);
      if(!x){missing=true;return}
      if(x.created_at&&r.at<x.created_at)issues.push('编号早于记忆创建');
      use('记忆编号',x.space_id);
    }
    if(['create','decay','strengthen','strengthen-skipped','status','manual-edit','correct','archive','forget'].includes(r.op))unit(r.target);
    else if(['link','link-decay'].includes(r.op)){
      const pair=r.target?.split('↔')||[];
      if(pair.length===2&&pair[0]!==pair[1])pair.forEach(unit);else missing=true;
    }else if(['doc-add','doc-digest','doc-remove'].includes(r.op))use('资料编号',documents.get(r.target)?.space_id);
    else if(['loop-add','loop-close'].includes(r.op))use('事项编号',loops.get(r.target));
    else if(['brain-approve','soul-write','space-import','soul-version-purge','brain-write','core-overflow','soul-correction','soul-dependents'].includes(r.op))use('空间编号',r.target);
    else missing=true;
    const doc=r.op?.startsWith('doc-')&&documents.get(r.target);
    const sessionIds=new Set([r.sid,r.session,after.sid,after.session,before.sid,before.session,doc?.sid].filter(x=>typeof x==='string'&&x));
    if(r.op==='space-import'&&!sessionIds.size)missing=true;
    if(sessionIds.size>1)issues.push('会话不一致');
    for(const sid of sessionIds){
      const set=headers.get(sid);
      if(!source||!set?.size)missing=true;
      else if(set.size!==1||!set.has(source))issues.push('工作区不符');
      else evidence.push('原会话与工作区');
      for(const id of sessionSpaces.get(sid)||[])use('会话绑定',id);
    }
    for(const v of [r,before,after]){
      if(typeof v!=='object')continue;
      for(const key of ['cwd','workspace'])if(typeof v[key]==='string'&&v[key]&&(!source||pathKey(v[key])!==source))issues.push('工作区不符');
      for(const key of ['space_id','space'])if(typeof v[key]==='string'&&v[key]&&v[key]!=='unknown'){
        if(!spaces.has(v[key])&&ids.size)issues.push('原空间已不存在');
        use('原空间字段',v[key]);
      }
      if(v.unit_id)unit(v.unit_id);
    }
    if(ids.size>1)issues.push('证据指向不同空间');
    const state=issues.length?'review':missing||ids.size!==1?'history':'moved';
    return {state,owner:state==='moved'?[...ids][0]:null,why:[...new Set(issues.length?issues:missing?['缺少完整来源']:evidence)]};
  };
}
// 冻结清单同时绑定原始行号与内容。补齐了会话头也不能代替人工确认。
export function pendingReview(file){
  if(!file)return [];
  const db=new DatabaseSync(file,{readOnly:true});
  try{return db.prepare("SELECT seq,digest,reason FROM receipts WHERE state='review' ORDER BY seq").all()}
  finally{db.close()}
}
export function organizeReceipts(db,lib,held,context={},exceptions=[],moves=new Map()){
  const review=new Map((context.review||[]).map(x=>[x.seq,x]));
  requireOk(review.size===(context.review?.length||0),'待核清单有重复编号');
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name));
  const rows=(name,cols)=>tables.has(name)?db.prepare('SELECT '+cols+' FROM '+name).all():[];
  const bindings=new Map();
  for(const {sid,space_id} of [...rows('segments','sid,space_id'),...rows('documents','sid,space_id'),...rows('spaces','session_id AS sid,id AS space_id')]){
    if(!sid||!space_id)continue;
    if(!bindings.has(sid))bindings.set(sid,new Set());
    bindings.get(sid).add(space_id);
  }
  const decide=receiptResolver({...context,spaces:new Set(lib.all().map(x=>x.id)),sessionSpaces:bindings,
    units:new Map(rows('units','id,space_id,created_at').map(x=>[x.id,x])),
    documents:new Map(rows('documents','id,space_id,sid').map(x=>[x.id,x])),
    loops:new Map(rows('open_loops','id,space_id').map(x=>[x.id,x.space_id]))});
  const archive=new DatabaseSync(join(lib.home,history));
  const counts={moved:0,review:0,history:0};
  try{
    archive.exec('CREATE TABLE receipts(seq INTEGER PRIMARY KEY,state TEXT,digest TEXT UNIQUE,reason TEXT,payload TEXT);BEGIN');
    archive.exec('CREATE TABLE exceptions(tbl TEXT,digest TEXT,payload TEXT)');
    const save=archive.prepare('INSERT INTO exceptions VALUES(?,?,?)');
    for(const {tbl,payload} of exceptions)save.run(tbl,hash(payload),payload);
    const insert=archive.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)');
    for(const x of held){
      const row=JSON.parse(x.payload);
      const locked=review.get(row.id);
      if(locked){
        requireOk(locked.digest===x.digest,'待核回执已变化，拒绝自动改判');
        review.delete(row.id);
      }
      const move=moves.get(row.id);
      if(move)requireOk(locked&&move.digest===x.digest,'批准的回执已变化');
      const {state,owner,why}=move?{state:'moved',owner:'default',why:[move.reason,move.proof]}:locked?{state:'review',why:JSON.parse(locked.reason)}:decide(row);
      if(owner){
        const s=lib.space(owner);
        if(move)s.log('receipt-map',String(row.id),{from:move.from,owner,digest:x.digest,proof:move.proof,reason:move.reason});
        s.run('INSERT INTO legacy VALUES(?,?,?)','receipts','matched:'+x.digest,x.payload);
        requireOk(hash(s.one('SELECT data FROM legacy WHERE tbl=? AND rowkey=?','receipts','matched:'+x.digest).data)===x.digest,'已归属回执不一致');
      }
      insert.run(row.id,state,x.digest,JSON.stringify(why),owner?null:x.payload);counts[state]++;
    }
    requireOk(!review.size,'待核回执缺失或已被改写');
    archive.exec('COMMIT');
    requireOk(archive.prepare('PRAGMA integrity_check').get().integrity_check==='ok','旧版历史校验失败');
    requireOk(counts.moved+counts.review+counts.history===held.length,'回执计数不符');
    return counts;
  }finally{archive.close()}
}
export function historyPage(lib,{state='history',page=0}={}){
  requireOk(['history','review'].includes(state)&&Number.isSafeInteger(page)&&page>=0&&page<=100000,'旧历史筛选错误');
  const file=join(lib.home,history);
  if(!existsSync(file))return {counts:{},rows:[]};
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const counts=Object.fromEntries(db.prepare('SELECT state,count(*) n FROM receipts GROUP BY state').all().map(x=>[x.state,x.n]));
    const rows=db.prepare('SELECT seq,reason,payload FROM receipts WHERE state=? ORDER BY seq DESC LIMIT 20 OFFSET ?').all(state,page*20)
      .map(r=>({id:r.seq,why:JSON.parse(r.reason),record:JSON.parse(r.payload)}));
    const present=db.prepare("SELECT 1 FROM sqlite_master WHERE name='exceptions' AND type='table'").get();
    const exceptions=present?Object.fromEntries(db.prepare('SELECT tbl,count(*) n FROM exceptions GROUP BY tbl').all().map(x=>[x.tbl,x.n])):{};
    return {counts,rows,exceptions};
  }finally{db.close()}
}

