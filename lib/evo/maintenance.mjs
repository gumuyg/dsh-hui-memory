import {existsSync,readFileSync,statSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {straight} from './safe.mjs';
import {Fleet,catalog,publish,normalize} from './fleet.mjs';
import {Library,hash,now,uid,requireOk} from './db.mjs';
import {models} from './models.mjs';
import {backup,restore} from './migration.mjs';
import {workspaceKey} from './decisions.mjs';

function disable(lib,target,whole){
  for(const {id} of lib.all()){
    const s=lib.space(id);
    s.atomic(()=>{
      const shares=s.get('shares',[]);
      if(shares.some(x=>!x.revoked&&(whole||x.target===target)))
        s.set('shares',shares.map(x=>whole||x.target===target?{...x,revoked:true}:x));
      if(!whole)return;
      s.run('UPDATE grants SET revoked=1');
      s.set('paused',true);s.set('independent',false);s.set('verified',null);s.set('host',null);
      s.set('journal-job',null);s.set('epoch',s.get('epoch',0)+1);
      if(s.get('journal'))s.set('journal',{...s.get('journal'),auto:false});
      if(s.get('models'))s.set('models',{items:models(s).items.map(p=>({...p,checked:0,enabled:false})),bindings:{}});
      s.log('library-paused',id);
    });
  }
}
function available(fleet){
  const choices=[];
  for(const lib of fleet.libs.values()){
    const s=lib.space(lib.entry.space);
    for(const p of models(s).items)if(p.kind==='dsh'&&p.enabled&&p.checked)
      choices.push({key:hash([lib.key,p]),label:lib.entry.name+' · '+p.name,profile:p});
  }
  return choices;
}
function change(fleet,data,a,interrupt){
  const {action,id,confirm,model}=a,{home}=fleet;
  const active=data.entries,cold=data.cold??=[],copies=data.copies??=[];
  const all=[...active,...cold],item=all.find(x=>x.id===id);
  requireOk(item&&id===confirm&&['create','import','restore','rename','archive','backup'].includes(action),'请确认目标库和操作');
  const fresh=action==='create'||action==='import';
  let selected=id,copy;
  if(fresh||action==='rename'){
    const name=typeof a.name==='string'&&a.name.trim();
    requireOk(name&&name.length<=60&&!/[\p{Cc}\/\\]/u.test(name)&&!all.some(x=>x.name===name),'库名无效或已存在');
    if(action==='rename')item.name=name;
    else{
      requireOk(typeof a.workspace==='string'&&isAbsolute(a.workspace)&&statSync(straight(a.workspace)).isDirectory(),'请选择存在的本地工作目录');
      const workspace=workspaceKey(a.workspace);
      selected=uid();
      const entry={id:selected,name,workspace,space:'default'};
      normalize([...all,entry]);
      const profile=model&&available(fleet).find(x=>x.key===model)?.profile;
      requireOk(!model||profile,'模型授权已经变化');
      const dest=straight(join(home,data.generation,selected));
      requireOk(!existsSync(dest),'库目录被占用');
      if(action==='import')loadCopy(home,copies.find(x=>x.id===id&&x.copy===a.copy),dest);
      const lib=new Library(dest);
      try{
        if(action==='import')disable(lib,id,true);
        lib.save('workspace',workspace);lib.save('libraryId',selected);
        const s=lib.space();
        if(profile){
          const m=models(s),p={...profile,id:'host-'+uid(),version:1,checked:0};
          // 只复用模型描述。新工作区需以自己的会话验证后再启用。
          requireOk(m.items.length<16,'模型数达到上限');
          s.set('models',{items:[...m.items,p],bindings:Object.fromEntries(p.roles.map(role=>[role,p.id]))});
        }
        s.log('library-'+action,selected);
      }finally{lib.close()}
      active.push(entry);
    }
  }else if(action==='restore'){
    requireOk(cold.includes(item),'该库不在归档区');
    const dir=straight(join(home,data.generation,id));
    if(!existsSync(dir))loadCopy(home,copies.find(x=>x.copy===item.copy&&x.id===id),dir);
    const lib=new Library(dir);
    try{
      requireOk(lib.setting('libraryId')===id&&lib.setting('workspace')===item.workspace,'归档库身份不符');
      disable(lib,id,true);
    }finally{lib.close()}
    cold.splice(cold.indexOf(item),1);delete item.copy;active.push(item);
  }else{
    const lib=fleet.select(id);
    if(action==='archive'){
      requireOk(active.length>1,'至少保留一个可用库');
      for(const other of fleet.libs.values())disable(other,id,lib===other);
    }
    copy=uid();
    const dir=straight(join(home,'vault',copy));
    const report=backup(lib,dir);
    copies.push({id,copy,at:report.at,name:item.name,seal:hash(report)});
    if(action==='archive'){
      active.splice(active.indexOf(item),1);cold.push({...item,copy});
    }
  }
  normalize([...active,...cold]);
  const audit=[...(data.audit||[]),{id:selected,action,at:now(),copy}];
  interrupt?.();
  publish(home,{...data,cold,copies,audit});
  return {id:selected,copy};
}
function loadCopy(root,x,dest){
  requireOk(x&&/^[a-f0-9-]{36}$/.test(x.copy),'请选择已验证的本机备份');
  const dir=straight(join(root,'vault',x.copy));
  requireOk(hash(JSON.parse(readFileSync(straight(join(dir,'backup.json')))))===x.seal,'备份目录已变化');
  restore(dir,dest);
}
export function maintenance(fleet,a,interrupt){
  fleet.check();
  requireOk(fleet.multi,'当前不是独立多库审核台');
  const data=catalog(fleet.home);
  if(a.action==='status')return {entries:data.entries,cold:data.cold||[],copies:data.copies||[],audit:(data.audit||[]).slice(-12),
    models:available(fleet).map(({key,label})=>({key,label}))};
  for(const lib of fleet.libs.values())for(const s of lib.pool.values())
    requireOk(!s.busy&&!s.growing&&!s.db.isTransaction,'仍有操作占用');
  const lease=fleet.lease;
  lease.exec('ROLLBACK');
  let committed=false;
  try{
    try{lease.exec('BEGIN EXCLUSIVE')}catch{throw Error('其他工作台或后台正在占用，请先退出')}
    fleet.check();
    const res=change(fleet,data,a,interrupt);
    committed=true;
    return res;
  }finally{
    if(committed){
      fleet.close();
      const next=new Fleet(fleet.home);
      Object.assign(fleet,next);
      for(const lib of fleet.libs.values())lib.fleet=fleet;
    }else{
      if(lease.isTransaction)lease.exec('ROLLBACK');
      lease.exec('BEGIN; SELECT count(*) FROM sqlite_schema');
    }
  }
}
