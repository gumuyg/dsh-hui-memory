import {straight,safeDB} from './safe.mjs';
import {existsSync,readFileSync,writeFileSync,renameSync,realpathSync,mkdirSync,lstatSync} from 'node:fs';
import {resolve,join,isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Library,hash,uid,now,requireOk} from './db.mjs';
import {workspaceKey} from './decisions.mjs';

const filename=root=>straight(join(root,'hub.json'));
const valid=id=>typeof id==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
export function publish(root,config){
  const file=filename(root),temp=file+'.'+uid();
  writeFileSync(temp,JSON.stringify(config),{flag:'wx',mode:0o600,flush:true});
  renameSync(temp,file);
}
export function catalog(root){
  const data=JSON.parse(readFileSync(filename(root),'utf8'));
  requireOk(data.phase==='ready'&&valid(data.generation),'正在恢复整组库，禁止访问');
  return data;
}
export function normalize(entries){
  const ids=new Set(),paths=new Set();
  requireOk(entries.length>0,'缺少库');
  return entries.map(({id,name,workspace,space='default'})=>{
    requireOk(valid(id)&&!ids.has(id)&&typeof name==='string'&&name.trim()&&isAbsolute(workspace),'库描述无效');
    const path=workspaceKey(workspace);
    requireOk(!paths.has(path),'工作区映射不唯一');
    paths.add(path);ids.add(id);
    return {id,name,workspace:path,space};
  });
}
export function initialize(root,entries,copy){
  requireOk(!existsSync(filename(root))&&!existsSync(join(root,'registry.db')),'请使用全新候选目录');
  const generation=uid(),list=normalize(entries);
  mkdirSync(root,{recursive:true});
  for(const entry of list){
    const dest=join(root,generation,entry.id);
    copy?.(entry,dest);
    if(copy)requireOk(existsSync(join(dest,'registry.db')),'副本不完整');
    const lib=new Library(dest);
    try{
      requireOk(!lib.setting('workspace')||lib.setting('workspace')===entry.workspace,'原工作区与所选库不符');
      lib.save('workspace',entry.workspace);lib.save('libraryId',entry.id);lib.space(entry.space);
    }finally{lib.close()}
  }
  publish(root,{phase:'ready',entries:list,generation});
}
export class Fleet {
  constructor(root,space='default'){
    this.closed=false;this.home=realpathSync(straight(root));
    this.multi=existsSync(filename(root));
    if(this.multi){
      this.lease=new DatabaseSync(safeDB(join(this.home,'maintenance.db')));
      this.lease.exec('BEGIN; SELECT count(*) FROM sqlite_schema');
    }
    let data;
    try{data=this.multi?catalog(root):null}catch(e){this.lease?.close();throw e}
    this.epoch=hash(data);this.libs=new Map();
    try{
      for(const item of data?normalize(data.entries):[{id:'local',name:'本地库',space}]){
        const dir=data?join(this.home,data.generation,item.id):this.home;
        const registry=join(dir,'registry.db');
        requireOk(existsSync(registry)&&realpathSync(dir)===dir&&!lstatSync(registry).isSymbolicLink(),'缺少独立库或存在路径重定向');
        const lib=new Library(dir);
        lib.fleet=this;lib.key=item.id;lib.entry=item;
        this.libs.set(item.id,lib);
        if(data)requireOk(lib.setting('libraryId')===item.id&&lib.setting('workspace')===item.workspace,'库标识不匹配');
        else item.workspace=lib.setting('workspace');
        for(const {id} of lib.all())requireOk(!lstatSync(lib.path(id)).isSymbolicLink(),'空间重定向');
        lib.space(item.space);
      }
      if(data){
        this.sessions=new DatabaseSync(safeDB(join(root,'bindings.db')));
        this.sessions.exec('PRAGMA busy_timeout=3500; CREATE TABLE IF NOT EXISTS bindings(k PRIMARY KEY,library,workspace,space)');
      }
    }catch(e){this.close();throw e}
  }
  check(){
    requireOk(!this.closed&&(!this.multi||hash(catalog(this.home))===this.epoch),'库目录已变化，请重新连接');
  }
  list(){
    this.check();
    return {epoch:this.epoch,entries:Array.from(this.libs.values(),({entry:{id,name,space}})=>({id,name,space}))};
  }
  select(id,epoch=this.epoch){
    this.check();
    const lib=this.libs.get(id||(!this.multi?'local':''));
    requireOk(lib&&epoch===this.epoch,'库不存在或版本已过期');
    return lib;
  }
  verify(id,sessionId){
    const lib=this.select(id);
    if(this.multi){
      const row=this.sessions.prepare('SELECT * FROM bindings WHERE k=?').get(hash(String(sessionId)));
      requireOk(row&&row.library===id&&row.workspace===hash(lib.entry.workspace)&&row.space===lib.entry.space,'会话归属不匹配');
    }
    return lib;
  }
  resolve(sessionId){
    this.check();
    if(typeof sessionId!=='string'||!sessionId)return null;
    if(!this.multi){
      const lib=this.libs.get('local');
      return lib?{library:lib.key,space:lib.entry.space,sessionId}:null;
    }
    const row=this.sessions.prepare('SELECT library,workspace,space FROM bindings WHERE k=?').get(hash(sessionId));
    if(!row)return null;
    const lib=this.libs.get(row.library);
    if(!lib||row.workspace!==hash(lib.entry.workspace)||row.space!==lib.entry.space)return null;
    return {library:lib.key,space:lib.entry.space,sessionId};
  }
  bind(session,requested){
    this.check();
    const cwd=session?.header?.cwd;
    const key=typeof cwd==='string'&&cwd?workspaceKey(cwd):null;
    const lib=[...this.libs.values()].find(l=>!l.entry.workspace||l.entry.workspace===key);
    requireOk(lib&&(!requested||requested===lib.key),'工具工作区与记忆库不匹配');
    const {id,space}=lib.entry;
    if(this.multi){
      requireOk(typeof session?.id==='string'&&session.id,'缺少会话身份');
      this.sessions.prepare('INSERT OR IGNORE INTO bindings VALUES(?,?,?,?)').run(hash(session.id),id,hash(key),space);
      this.verify(id,session.id);
    }
    return {id,lib,s:lib.space(space),space};
  }
  close(){
    if(this.closed)return;
    this.closed=true;this.sessions?.close();
    for(const lib of this.libs.values())lib.close();
    this.lease?.close();
  }
}

