import {straight} from './safe.mjs';
import {decisions,equivalent,workspaceKey} from './decisions.mjs';
import {organizeReceipts} from './receipts.mjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, renameSync, mkdtempSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { Library,uid,now,ref,requireOk,clamp,hash } from './db.mjs';

const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const raw=row=>JSON.stringify(row,(_,v)=>v instanceof Uint8Array?{base64:Buffer.from(v).toString('base64')}:v);
const check=db=>requireOk(db.prepare('pragma integrity_check').get().integrity_check==='ok'&&!db.prepare('pragma foreign_key_check').get(),'数据库完整性检查失败');
const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2),{flag:'wx'});
export function copySQLite(db,file){
  requireOk(!existsSync(file),'备份已存在');
  db.prepare('VACUUM INTO ?').run(resolve(file));
  const copy=new DatabaseSync(file,{readOnly:true});
  try {check(copy)} finally {copy.close()}
  return sha(file);
}
function staging(to,fn){
  to=straight(resolve(to));requireOk(!existsSync(to),'目标必须是新目录');
  mkdirSync(dirname(to),{recursive:true});
  const dir=mkdtempSync(join(dirname(to),'.hui-stage-'));
  const result=fn(dir);
  // Windows 索引服务可能短时占用已关闭的暂存目录。目标一旦出现立刻中止。
  for(let retry=0;;retry++){
    try{renameSync(dir,to);break}
    catch(e){
      if(process.platform!=='win32'||!['EPERM','EBUSY'].includes(e.code)||retry>=4||existsSync(to))throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30*2**retry);
    }
  }
  return result;
}
export function backup(lib,to){
  return staging(to,dir=>{
    const files={};
    // 每库独立一致快照。全局备份在维护窗口执行。
    // 依次备份多个 WAL 库，任何一个发生并发写入都不能发布这套快照。
    const watch=[lib.db,...lib.all().map(({id})=>lib.space(id).db)];
    const stamp=()=>watch.map(db=>db.prepare('PRAGMA data_version').get().data_version);
    const before=stamp();
    files['registry.db']=copySQLite(lib.db,join(dir,'registry.db'));
    for(const {id} of lib.all()){
      const name='space-'+hash(id)+'.db';
      files[name]=copySQLite(lib.space(id).db,join(dir,name));
    }
    const old='legacy-history.sqlite',path=straight(join(lib.home,old));
    if(existsSync(path)){
      const db=new DatabaseSync(path,{readOnly:true});
      try{files[old]=copySQLite(db,join(dir,old))}finally{db.close()}
    }
    requireOk(hash(before)===hash(stamp()),'备份期间仍有写入，请在维护窗口重新备份');
    const report={schema:1,at:now(),files};
    save(join(dir,'backup.json'),report);return report;
  });
}
export function restore(from,to){
  return staging(to,dir=>{
    const {files,schema}=JSON.parse(readFileSync(straight(join(from,'backup.json'))));
    requireOk(schema===1&&files['registry.db'],'备份格式错误');
    for(const [name,sum] of Object.entries(files)){
      requireOk(/^(?:(?:registry|space-[0-9a-f]{64})\.db|legacy-history\.sqlite)$/.test(name)&&sha(straight(join(from,name)))===sum,'备份校验失败');
      copyFileSync(join(from,name),join(dir,name));
      requireOk(sha(join(dir,name))===sum,'备份复制期间发生变化');
    }
    const lib=new Library(dir);
    try {
      requireOk(!lib.setting('migrationId')||files['legacy-history.sqlite'],'缺少独立历史档案');
      for(const {id} of lib.all())requireOk(files['space-'+hash(id)+'.db'],'缺少空间备份');
      for(const {id} of lib.all()){
        const s=lib.space(id);
        check(s.db);
        s.db.exec('UPDATE grants SET revoked=1');
        s.set('host',null);s.set('verified',null);
        if(s.get('shares'))s.set('shares',s.get('shares').map(x=>({...x,revoked:true})));
        if(s.get('live')){
          const key='skill:'+s.get('live'),j=s.get(key);
          if(j)s.set(key,{...j,state:'rolled',reason:'整组恢复后重新审核',end:now()});
          s.set('live',null);
        }
        if(s.get('journal-job'))s.set('journal-job',null);
        if(s.get('journal')?.auto)s.set('journal',{...s.get('journal'),auto:false});
        const job=s.get('extractJob');
        if(job&&['waiting','working'].includes(job.state))s.set('extractJob',{...job,state:'changed'});
        s.set('independent',false);s.set('serviceAt',0);s.set('desktopAt',0);
          s.set('auto',null);s.set('paused',true);s.set('epoch',s.get('epoch',0)+1);
        s.log('restore',id);
      }
      return {restored:lib.all().length,paused:true};
    } finally {lib.close()}
  });
}
export function migrationPlan(file){
  requireOk(!existsSync(file+'-wal')||!readFileSync(file+'-wal').length,'请先提供已完成检查点的离线副本');
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    check(db);
    const units=db.prepare('SELECT count(*) n FROM units').get().n;
    const plan={sha256:sha(file),units,schema:1};
    return {...plan,planId:hash(plan)};
  }finally{db.close()}
}
// 对旧库先取离线备份。无法唯一判定归属的全局历史只留在离线备份，不推入任一空间。
export function migrate(file,to,planId,context={}){
  const plan=migrationPlan(file);
  requireOk(plan.planId===planId,'必须核对迁移方案及源文件版本');
  return staging(to,dir=>{
    const old=join(dir,'before.sqlite');
    copyFileSync(file,old);requireOk(sha(old)===plan.sha256,'备份校验失败');
    const db=new DatabaseSync(old,{readOnly:true});
    const lib=new Library(join(dir,'spaces'));
    const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
    const scan=(name)=>tables.has(name)?db.prepare('SELECT * FROM '+name).iterate():[];
    const owner=new Map(), docs=new Map(), info=new Map(), chunks=new Map();
    const conflicts=new Set(),pairs=[],exceptions=[],migrationId=uid();
    lib.save('migrationId',migrationId);
    const report={...plan,migrationId,spaces:{},unassigned:{},rows:0,links:0,documents:0,verified:0,untrustedVectors:0};
    const receiptFile=join(dir,'quarantine.sqlite');
    const quarantine=new DatabaseSync(receiptFile);
    quarantine.exec('CREATE TABLE held(seq INTEGER PRIMARY KEY, digest TEXT NOT NULL, payload TEXT NOT NULL, provenance TEXT NOT NULL); BEGIN');
    const hold=quarantine.prepare('INSERT INTO held(digest,payload,provenance) VALUES(?,?,?)');
    const unassigned=(tbl,row)=>{
      report.unassigned[tbl]=(report.unassigned[tbl]||0)+1;
      if(tbl!=='receipts')exceptions.push({tbl,payload:raw(row)});
    };
    const ensure=id=>{if(!lib.info(id))lib.create(id,id);return lib.space(id)};
    const persist=(s,table,key,row)=>{
      const src=raw(row);
      s.run('INSERT INTO legacy VALUES(?,?,?)',table,String(key),src);
      requireOk(s.one('SELECT data FROM legacy WHERE tbl=? AND rowkey=?',table,String(key)).data===src,'原字段不一致');
      report.verified++;
    };
    try{
      const approved=decisions(db,plan,context);
      if(context.approval){
        lib.save('workspace',workspaceKey(context.workspace));
        lib.save('inactiveSpaces',approved.inactive);
        lib.save('approvalHash',context.approvalHash);
        report.approval={digest:context.approvalHash,receipts:approved.moves.size,reviews:approved.reviews.size,
          inactive:approved.inactive,duplicates:0};
        persist(lib.space(),'migration-approval',context.approvalHash,context.approval);
      }
      for(const r of scan('spaces')){
        const s=ensure(r.id);info.set(r.id,r);
        lib.db.prepare('UPDATE spaces SET name=? WHERE id=?').run(r.name||r.id,r.id);
        persist(s,'spaces',r.id,r);
        if(r.soul)s.add({id:'@core',kind:'core',claim:'人格核心',body:r.soul,status:'fixed',source:'legacy',confidence:1},'import');
      }
      for(const r of scan('units')){const id=r.space_id||'default';owner.set(r.id,id);ensure(id)}
      for(const r of scan('documents')){const id=approved.docs.has(r.id)?'default':r.space_id||'default';docs.set(r.id,id);ensure(id)}
      for(const r of scan('conflicts')){
        if(Number(r.resolved)===1)continue;
        const a=r.a_unit,b=r.b_unit;
        if(approved.reviews.has(a)&&approved.reviews.has(b))continue;
        if(owner.has(a))conflicts.add(a);
        if(owner.has(b))conflicts.add(b);
        if(a!==b&&owner.has(a)&&owner.get(a)===owner.get(b))pairs.push([a,b]);
      }
      report.unresolvedPairs=pairs.length;
      for(const {id} of lib.all())lib.space(id).db.exec('BEGIN IMMEDIATE');
      for(const r of scan('units')){
        const s=lib.space(owner.get(r.id));
        const status=r.superseded_by?'superseded':({tombstone:'archived',deep:'deep',fixed:'fixed',superseded:'superseded'})[r.status]||'active';
        const x=s.add({id:r.id,kind:'fact',claim:r.claim||r.body?.slice(0,240)||r.id,body:r.body||'',truth:'reported',
          source:'legacy',at:r.occurred_at||r.encoded_at||r.created_at||0,recorded:r.created_at||r.encoded_at||0,
          until:r.invalid_at||r.valid_until||null,status,confidence:clamp(r.confidence??1),strength:clamp(r.strength??.5),
          conflict:approved.reviews.has(r.id)||conflicts.has(r.id)||r.status==='conflict'||!!r.needs_review,extra:{anchored:!!r.anchored,emotion:r.emotion||0,source:r.source}},'import');
        persist(s,'units',r.id,r);
        requireOk(hash(s.item(x.id).body)===hash(r.body||'')&&s.item(x.id).claim===x.claim,'正文或主张不一致');
        const decision=approved.reviews.get(r.id);
        if(decision){
          const {historical,reason,seq,proof,body,claim}=decision;
          const extra={...x.extra,review:{seq,reason,proof},...(historical?{historical:true,scope:{tense:'past'}}:{})};
          const current=s.update(x.id,1,{conflict:false,extra,...(body?{body,claim}:{})},'verified-history');
          s.log('verified-history',x.id,{before:ref(x),after:ref(current),reason,proof,seq,approval:context.approvalHash});
        }
        report.rows++;
      }
      for(const r of scan('units'))if(r.superseded_by&&owner.get(r.id)===owner.get(r.superseded_by))
        lib.space(owner.get(r.id)).link(r.superseded_by,r.id,'corrects',1);
      for(const [a,b] of pairs){
        const s=lib.space(owner.get(a));
        s.link(a,b,'冲突',1,[ref(s.item(a)),ref(s.item(b))]);
      }
      let n=0;
      for(const r of scan('links')){
        const space=owner.get(r.src);
        if(!space||space!==owner.get(r.dst)||r.src===r.dst){unassigned('links',r);continue}
        const s=lib.space(space);
        s.link(r.src,r.dst,r.kind||'related',clamp(r.w??.5),[],r.updated_at||0);
        persist(s,'links',++n,r);
        requireOk(s.one('SELECT w FROM edges WHERE src=? AND dst=? AND kind=?',r.src,r.dst,r.kind||'related').w===clamp(r.w??.5),'关系核对失败');
        report.links++;
      }
      for(const r of scan('doc_chunks')){
        if(!docs.has(r.doc_id)||(r.space_id&&r.space_id!==(approved.docs.get(r.doc_id)?.from||docs.get(r.doc_id)))){unassigned('doc_chunks',r);continue}
        if(!chunks.has(r.doc_id))chunks.set(r.doc_id,[]);
        chunks.get(r.doc_id).push(r);
      }
      for(const r of scan('documents')){
        const s=lib.space(docs.get(r.id)),parts=(chunks.get(r.id)||[]).sort((a,b)=>a.ord-b.ord);
        const move=approved.docs.get(r.id);
        let duplicate;
        if(move){
          requireOk(parts.length===r.chunks&&hash(parts)===move.partsHash,'导入资料分段不一致');
          duplicate=db.prepare("SELECT * FROM documents WHERE space_id='default' AND sha=? ORDER BY id").all(r.sha)
            .find(d=>equivalent(r,d,parts,[...(chunks.get(d.id)||[])].sort((a,b)=>a.ord-b.ord)));
          if(duplicate)report.approval.duplicates++;
        }
        const zone=r.origin==='session'||r.sid||move?'internal':'external';
        const doc=s.add({id:'doc:'+r.id,kind:'document',claim:r.title||r.id,zone,body:parts.map(c=>c.text).join('\n'),
          status:duplicate||r.archived||r.superseded_by?'archived':'active',at:r.occurred_at||r.created_at||0,
          source:'legacy',extra:{source:r.source,original:r.id,version:r.version||1,
            ...(move?{originalSpace:move.from,receipt:move.seq,sid:move.evidence.sid,sha:r.sha,proof:move.proof,duplicateOf:duplicate?.id}:{} )}},'import');
        persist(s,'documents',r.id,r);report.documents++;
        for(const part of parts){
          const p=s.add({id:'part:'+part.id,kind:'passage',claim:part.text.slice(0,120)||doc.claim,body:part.text,
            status:part.archived?'archived':doc.status,zone,source:doc.id,at:doc.at,evidence:[ref(doc,String(part.ord))]},'import');
          s.link(doc.id,p.id,'contains',1,[ref(doc)]);
          persist(s,'doc_chunks',part.id,part);
        }
      }
      for(const name of ['observations','receipts','tombstones','conflicts','proposals','doc_lineage','refs','open_loops','segments','soul_versions','embedding_vectors','doc_vectors']){
        for(const r of scan(name)){
          const move=approved.docs.get(r.doc_id);
          const space=move&&r.space_id===move.from?'default':r.space_id||owner.get(r.unit_id||r.a_unit)||docs.get(r.doc_id);
          if(!space||!lib.info(space)||(r.b_unit&&owner.get(r.b_unit)!==space)||
             (r.unit_id&&owner.has(r.unit_id)&&owner.get(r.unit_id)!==space)||
             (r.doc_id&&docs.get(r.doc_id)!==space)){
          if(name==='receipts'){
            const record=raw(r);
            hold.run(hash(record),record,plan.sha256);
          }
          unassigned(name,r);continue;
        }
          const s=lib.space(space);persist(s,name,++n,r);
          if(name.endsWith('vectors'))report.untrustedVectors++;
          if(name==='doc_lineage'&&s.item(r.unit_id)&&s.item('doc:'+r.doc_id))s.link('doc:'+r.doc_id,r.unit_id,'legacy-evidence',1,[ref(s.item('doc:'+r.doc_id))]);
        }
      }
      quarantine.exec('COMMIT');check(quarantine);
      const held=quarantine.prepare('SELECT digest,payload FROM held').all();
      requireOk(held.length===(report.unassigned.receipts||0)&&held.every(r=>r.digest===hash(r.payload)),'隔离回执核对失败');
      report.receipts=organizeReceipts(db,lib,held,context,exceptions,approved.moves);
      report.verified+=report.receipts.moved;
      report.unassigned.receipts=report.receipts.history+report.receipts.review;
      for(const {id} of lib.all()){
        const s=lib.space(id);
        s.db.exec('COMMIT');check(s.db);
        s.db.exec("INSERT INTO words(words) VALUES('integrity-check')");
        Object.defineProperty(report.spaces,id,{value:{records:s.one('SELECT count(*) n FROM items').n,
          edges:s.one('SELECT count(*) n FROM edges').n,originals:s.one('SELECT count(*) n FROM legacy').n},enumerable:true});
      }
      report.quarantine={count:held.length,sha256:sha(receiptFile)};
      requireOk(report.units===report.rows&&sha(file)===plan.sha256,'源数据发生变化');
      save(join(dir,'migration.json'),report);
      return report;
    }finally{quarantine.close();db.close();lib.close()}
  });
}
// 保全核验包括全部历史版本和运行资料，不依赖最新正文恰好相同。
function contentStamp(s){
  const digest=createHash('sha256');
  for(const table of ['items','versions','events','edges','feedback','deliveries','plans','vectors','legacy']){
    digest.update(table);
    for(const row of s.stmt('SELECT * FROM '+table+' ORDER BY rowid').iterate())digest.update(raw(row)).update('\\n');
  }
  return digest.digest('hex');
}
export function rollback(from,to,live){
  const file=join(from,'before.sqlite');
  const {sha256,migrationId}=JSON.parse(readFileSync(join(from,'migration.json')));
  requireOk(sha(file)===sha256,'旧库备份校验失败');
  requireOk(live&&!existsSync(to)&&existsSync(join(live,'registry.db')),'必须指定现用候选库和全新回退路径');
  // 不向旧格式倒灌有损数据。先保全切换后的完整库并实际恢复，再允许生成旧版回退副本。
  const lib=new Library(live),preserved=to+'.preserved';
  let rows=0;
  try{
    requireOk(migrationId&&migrationId===lib.setting('migrationId'),'现用库不是本次迁移的副本');
    const current=()=>lib.all().map(({id})=>{
      const s=lib.space(id);
      return [id,s.one('SELECT count(*) n FROM items').n,contentStamp(s)];
    });
    const before=current();
    backup(lib,preserved);restore(preserved,to+'.verified');
    const restored=new Library(to+'.verified');
    try{
      for(const [id,count,digest] of before){
        const s=restored.space(id);
        requireOk(contentStamp(s)===digest,'新增记忆或历史版本保全未通过');
        rows+=count;
      }
      requireOk(hash(before)===hash(current()),'保全期间仍有写入，暂停后重新备份');
    }finally{restored.close()}
  }finally{lib.close()}
  copyFileSync(file,to,1);
  requireOk(sha(to)===sha256,'恢复副本校验失败');
  return {restored:true,sha256,rows,preserved,requiresReconciliation:true,notice:'新增记录已保全到独立副本，旧版不可直接读取。合并核实前禁止删除保全目录。'};
}
