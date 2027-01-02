import {straight,safeDB} from './safe.mjs';
import {existsSync,readFileSync,readdirSync,copyFileSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {Library,uid,hash,requireOk} from './db.mjs';
import {initialize,catalog,publish} from './fleet.mjs';
import {backup,restore,copySQLite} from './migration.mjs';
import {reindex} from './store.mjs';
import {coverage} from './vectors.mjs';

function digest(db,table){
  const sum=createHash('sha256');
  for(const row of db.prepare('SELECT * FROM '+table+' ORDER BY rowid').iterate()){
    for(const v of Object.values(row))sum.update(v instanceof Uint8Array?v:JSON.stringify(v)).update('\0');
  }
  return sum.digest('hex');
}
export function inspect(lib){
  const spaces=[];
  for(const {id} of lib.all()){
    const s=lib.space(id),v=coverage(s);
    const check=s.one("SELECT count(*) n FROM items i LEFT JOIN versions v ON i.id=v.id AND i.version=v.version WHERE v.data IS NULL OR v.data!=i.data");
    requireOk(!check.n&&s.one('PRAGMA integrity_check').integrity_check==='ok'&&!s.one('PRAGMA foreign_key_check'),'记忆版本或外键不完整');
    let bad=0;
    for(const {vec} of s.stmt('SELECT vec FROM vectors WHERE generation=?').iterate(s.get('generation')?.id||'')){
      if(vec.length!==4096){bad++;continue}
      const a=new Float32Array(vec.buffer,vec.byteOffset,1024);
      if(!a.every(Number.isFinite)||!a.some(x=>x))bad++;
    }
    const tables=['items','versions','edges','events','vectors','legacy','deliveries','feedback','plans','moments','origins','labels','suggestions'];
    const proof=tables.map(k=>digest(s.db,k));
    spaces.push({id:hash(id),proof:hash(proof),bad,total:v.total,covered:v.count,missing:v.missing,
      items:s.one('SELECT count(*) n FROM items').n,versions:s.one('SELECT count(*) n FROM versions').n,
      archived:s.one("SELECT count(*) n FROM items WHERE status='archived'").n});
  }
  const file=join(lib.home,'legacy-history.sqlite');
  let history;
  if(existsSync(file)){
    const db=new DatabaseSync(safeDB(file),{readOnly:true});
    try{history=hash(['receipts','exceptions'].map(k=>digest(db,k)))}finally{db.close()}
  }
  return {spaces,history,retired:lib.setting('inactiveSpaces',[]).length};
}
function journalsAt(root){
  const files=readdirSync(root).filter(n=>n.startsWith('journal-')).sort();
  requireOk(files.every(name=>/^journal-[a-f0-9]{64}\.db$/.test(name)),'日记水位仍有未结写入或未知文件');
  return files;
}
export function importPair(from,root){
  straight(from);straight(root);
  requireOk(!existsSync(root),'请指定未使用的新目录');
  const ids=['project','role'];
  const manifest=()=>ids.flatMap(id=>{
    const dir=join(from,id),names=readdirSync(dir).sort();
    requireOk(!names.some(name=>/-(wal|journal)$/.test(name)),'仅接受已停写的离线快照');
    return names.filter(file=>/^(registry|space-[0-9a-f]{64})\.db$|^legacy-history\.sqlite$/.test(file))
      .map(file=>({id,file,sum:createHash('sha256').update(readFileSync(straight(join(dir,file)))).digest('hex')}));
  });
  // 只在副本打开 SQLite，避免只读连接在源目录创建共享内存文件。
  const before=manifest();
  for(const {id,file,sum} of before){
    const dir=join(root,'source',id),target=join(dir,file);
    mkdirSync(dir,{recursive:true});copyFileSync(join(from,id,file),target);
    requireOk(createHash('sha256').update(readFileSync(target)).digest('hex')===sum,'复制校验失败');
  }
  requireOk(hash(before)===hash(manifest()),'离线源集合仍在变化');
  const entries=ids.map(id=>{
    const db=new DatabaseSync(join(root,'source',id,'registry.db'),{readOnly:true});
    try{
      const workspace=JSON.parse(db.prepare("SELECT data FROM settings WHERE key='workspace'").get().data);
      return {id,workspace,name:id==='role'?'Role':'Project'};
    }finally{db.close()}
  });
  // RC4 多库快照需把会话映射与两库一起迁入，不允许无声丢失绑定。
  const hub=join(from,'hub.json'),bindings=join(from,'bindings.db');
  if(existsSync(hub)||existsSync(bindings)){
    requireOk(existsSync(hub)&&existsSync(bindings)&&!existsSync(bindings+'-wal')&&!existsSync(bindings+'-journal'),'缺少已冻结的会话绑定');
    const pair=catalog(from);
    requireOk(pair.entries.length===entries.length&&entries.every(x=>pair.entries.some(y=>y.id===x.id&&y.workspace===x.workspace&&y.space==='default')),'快照的库或空间不匹配');
    const dst=join(root,'bindings.db');
    const stamp=hash(readFileSync(straight(bindings)).toString('base64'));
    copyFileSync(bindings,dst);
    requireOk([bindings,dst].every(file=>hash(readFileSync(file).toString('base64'))===stamp),'会话绑定在复制时变化');
    const db=new DatabaseSync(dst,{readOnly:true});
    try{
      requireOk(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','绑定库损坏');
      for(const row of db.prepare('SELECT * FROM bindings').iterate()){
        const x=entries.find(e=>e.id===row.library);
        requireOk(x&&hash(x.workspace)===row.workspace&&row.space==='default'&&/^[a-f0-9]{64}$/.test(row.k),'会话归属待核验');
      }
    }finally{db.close()}
  }
  // 水位与墓碑跟随离线快照，授权令牌仅在原进程内有效。源文件从不打开数据库连接。
  const journalFiles=journalsAt(from);
  for(const name of journalFiles){
    const src=safeDB(join(from,name)),dst=safeDB(join(root,name));
    const stamp=file=>createHash('sha256').update(readFileSync(straight(file))).digest('hex');
    const before=stamp(src);
    copyFileSync(src,dst);
    requireOk(before===stamp(src)&&before===stamp(dst),'日记索引在复制时变化');
    const db=new DatabaseSync(dst,{readOnly:true});
    try{
      requireOk(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'&&db.prepare('SELECT id FROM identity').get()?.id===name,'日记水位损坏或归属错误');
    }finally{db.close()}
  }
  requireOk(hash(journalFiles)===hash(journalsAt(from)),'日记索引集合仍在变化');
  // 仅接收已冻结且不含 WAL 的新快照，不连接运行宿主。
  initialize(root,entries,(entry,to)=>{
    const frozen=join(root,'source',entry.id);
    const lib=new Library(frozen);
    try{
      const path=join(root,'initial',entry.id);
      backup(lib,path);restore(path,to);
      const copy=new Library(to);
      try{
        for(const {id} of copy.all())reindex(copy.space(id));
        requireOk(hash(inspect(lib))===hash(inspect(copy)),'导入前后记录不符');
      }finally{copy.close()}
    }finally{lib.close()}
  });
  return catalog(root).generation;
}
function exclusive(root,fn){
  requireOk(existsSync(straight(join(root,'hub.json'))),'找不到独立库目录');
  const db=new DatabaseSync(safeDB(join(root,'maintenance.db')));
  try{
    try{db.exec('BEGIN EXCLUSIVE')}catch{throw Error('仍有工作台或后台服务运行，请先停写')}
    return fn();
  }finally{db.close()}
}
function members(root,data){
  requireOk(/^[a-z0-9-]+$/.test(data.generation)&&data.entries.length>=1,'整组目录无效');
  const libs=[];
  try{
    for(const {id} of data.entries){
      const dir=join(realpathSync(root),data.generation,id);
      requireOk(/^[a-z0-9_-]+$/.test(id)&&realpathSync(dir)===dir&&existsSync(join(dir,'registry.db')),'库目录已变化');
      const lib=new Library(dir);libs.push(lib);
      requireOk(lib.setting('libraryId')===id,'整组库身份错误');
      for(const item of lib.all())lib.space(item.id);
    }
    return libs;
  }catch(e){for(const lib of libs)lib.close();throw e}
}
function frozen(root,data,fn){
  const libs=members(root,data),locks=[];
  const bindings=join(root,'bindings.db');
  try{
    const files=libs.flatMap(lib=>[join(lib.home,'registry.db'),...lib.all().map(a=>lib.path(a.id)),join(lib.home,'legacy-history.sqlite')]);
    for(const file of [...files,bindings])if(existsSync(file)){
      const db=new DatabaseSync(safeDB(file));locks.push(db);db.exec('BEGIN IMMEDIATE');
    }
    const proof=libs.map(inspect);
    const sessions=existsSync(bindings)?digest(locks.at(-1),'bindings'):null;
    return fn(libs,proof,sessions);
  }finally{
    for(const db of locks.reverse())db.close();
    for(const lib of libs)lib.close();
  }
}
// 回退同样从当前已停写的最新数据产生新一代，保留全部版本和删除状态，不用旧备份覆盖新记录。
export function rotate(root,mode,afterCopy){
  requireOk(['switch','rollback'].includes(mode),'未知换代方式');
  return exclusive(root,()=>{
    const previous=catalog(root),generation=uid();
    return frozen(root,previous,(libs,proof,sessions)=>{
      const path=straight(join(root,'backups',generation));
      mkdirSync(path,{recursive:true});
      if(sessions){
        const db=new DatabaseSync(join(root,'bindings.db'),{readOnly:true});
        try{db.prepare('VACUUM INTO ?').run(join(path,'bindings.db'))}finally{db.close()}
      }
      for(const [i,lib] of libs.entries())backup(lib,join(path,previous.entries[i].id));
      // 维护锁已排除日记读端。只备份水位，切换和回退始终沿用根目录中的最新墓碑。
      const journals={};
      for(const name of journalsAt(root)){
        const db=new DatabaseSync(safeDB(join(root,name)),{readOnly:true});
        try{
          requireOk(db.prepare('SELECT id FROM identity').get()?.id===name,'日记索引归属不符');
          journals[name]=copySQLite(db,straight(join(path,name)));
        }finally{db.close()}
      }
      const manifest={previous,proof,sessions,mode,generation,journals};
      writeFileSync(join(path,'group.json'),JSON.stringify(manifest),{flag:'wx',flush:true});
      publish(root,{phase:'staging',generation,seal:hash(manifest)});
      for(const [i,entry] of previous.entries.entries()){
        const to=join(root,generation,entry.id);
        restore(join(path,entry.id),to);
        const target=new Library(to);
        try{
          requireOk(target.setting('libraryId')===entry.id&&hash(inspect(target))===hash(proof[i]),'写后数据或凭据校验失败');
          for(const {id} of target.all())reindex(target.space(id));
        }finally{target.close()}
        afterCopy?.(i,entry.id);
      }
      const next={...previous,phase:'ready',generation};
      publish(root,next);
      return {mode,generation,proof};
    });
  });
}
export function recover(root){
  return exclusive(root,()=>{
    const {phase,generation,seal}=JSON.parse(readFileSync(join(root,'hub.json')));
    requireOk(phase==='staging'&&/^[a-z0-9-]+$/.test(generation),'没有未完成切换');
    const manifest=JSON.parse(readFileSync(straight(join(root,'backups',generation,'group.json'))));
    requireOk(hash(manifest)===seal,'恢复凭据已变化');
    const journals=manifest.journals||{};
    const expected=Object.keys(journals).sort();
    requireOk(hash(journalsAt(root))===hash(expected),'缺少配套日记索引或集合已变化，拒绝恢复');
    for(const name of expected){
      const backupFile=straight(join(root,'backups',generation,name));
      requireOk(existsSync(backupFile)&&createHash('sha256').update(readFileSync(backupFile)).digest('hex')===journals[name],'日记索引备份校验失败');
      const db=new DatabaseSync(safeDB(join(root,name)),{readOnly:true});
      try{
        requireOk(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'&&db.prepare('SELECT id FROM identity').get()?.id===name,'日记索引损坏或归属不符');
      }finally{db.close()}
    }
    return frozen(root,manifest.previous,(_,proof,sessions)=>{
      requireOk(hash(proof)===hash(manifest.proof)&&sessions===manifest.sessions,'上一代内容已发生变化，禁止写入');
      publish(root,manifest.previous);
      return {recovered:true,mode:manifest.mode};
    });
  });
}

