import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {hash,now,requireOk,tx,uid} from './db.mjs';
import {safeDB} from './safe.mjs';
import {projection,validDay} from './diary.mjs';

// 位于库代次之外。只存编号、校验值和水位，从不存正文、补记和令牌。
function journal(a,create,fn){
  const path=safeDB(a.path);
  const fresh=!existsSync(path);
  requireOk(create||!fresh,'日记水位缺失，请重新核查');
  const db=new DatabaseSync(path);
  try{
    db.exec('PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF');
    return tx(db,()=>{
      if(fresh){
        db.exec('CREATE TABLE identity(id PRIMARY KEY)');
        db.prepare('INSERT INTO identity VALUES(?)').run(basename(path));
      }
      requireOk(db.prepare('SELECT id FROM identity').get()?.id===basename(path),'日记索引归属不符');
      if(create)db.exec(`CREATE TABLE IF NOT EXISTS streams(scope PRIMARY KEY,nonce);
        CREATE TABLE IF NOT EXISTS devices(id PRIMARY KEY,epoch);
        CREATE TABLE IF NOT EXISTS dead(id PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS changes(scope,seq INTEGER,day,stamp,revision,source,ids,PRIMARY KEY(scope,seq));
        CREATE INDEX IF NOT EXISTS daily ON changes(scope,day,seq)`);
      const row=db.prepare('SELECT nonce FROM streams WHERE scope=?').get(a.scope);
      const nonce=row?.nonce||uid();
      if(!row){
        requireOk(create,'同步范围不存在');
        db.prepare('INSERT INTO streams VALUES(?,?)').run(a.scope,nonce);
      }
      const stream=hash([nonce,a.scope,a.device]),seq=db.prepare('SELECT coalesce(max(seq),0) n FROM changes WHERE scope=?').get(a.scope).n;
      return fn(db,stream,seq);
    });
  }finally{db.close()}
}
function publish(db,a,values,from,seq){
  const last=db.prepare('SELECT * FROM changes WHERE scope=? AND day=? ORDER BY seq DESC LIMIT 1');
  const remove=db.prepare('INSERT OR IGNORE INTO dead VALUES(?)'),dead=db.prepare('SELECT 1 FROM dead WHERE id=?');
  const append=db.prepare('INSERT INTO changes VALUES(?,?,?,?,?,?,?)');
  const changes=[];
  for(const v of values)for(const id of v.withdrawn)remove.run(id);
  for(const day of a.days){
    const old=last.get(a.scope,day),v=values.find(x=>x.day===day);
    if(!v&&!old)continue;
    const ids=new Set(old?JSON.parse(old.ids):[]);
    const listed=new Set(v?[...v.events.map(e=>e.eventId),...v.withdrawn,...v.moved,...v.stale]:[]);
    for(const id of listed)ids.add(id);
    for(const id of ids)if(!listed.has(id))remove.run(id);
    const withdrawn=[...ids].filter(id=>dead.get(id));
    requireOk(withdrawn.length<=2048,'过期索引过大，请离线审核');
    const source=Math.max(old?.source||0,v?.revision||0);
    const hidden=!v||v.revision<source||v.events.some(e=>withdrawn.includes(e.eventId));
    const value=hidden?{schema:'hui.diary.v1',library:a.library,space:a.space,day,zone:v?.zone||Intl.DateTimeFormat().resolvedOptions().timeZone,
      state:'过期',events:[],moved:[],stale:[],withdrawn}:{...v,withdrawn,moved:v.moved.filter(id=>!dead.get(id))};
    const stamp=hash(value),changed=old?.stamp!==stamp;
    const revision=changed?Math.max(source,(old?.revision||0)+1):old.revision;
    if(changed)append.run(a.scope,++seq,day,stamp,revision,source,JSON.stringify([...ids]));
    const n=changed?seq:old.seq;
    // 同一日多个变化可合并。旧游标永远只得到最新可见投影及累计墓碑。
    if(n>from)changes.push({...value,revision,version:revision,sourceRevision:source,seq:n});
  }
  return {schema:'hui.diary.delta.v1',library:a.library,space:a.space,cursor:{epoch:a.epoch,stream:a.stream,seq},changes:changes.sort((x,y)=>x.seq-y.seq)};
}
function validate(c,stream,seq){
  requireOk(c?.stream===stream&&Number.isSafeInteger(c.seq)&&c.seq>=0&&c.seq<=seq,'游标不匹配');
}
function source(fleet,a){
  const lib=fleet.select(a.library,a.generation);
  requireOk(lib.info(a.space)&&!lib.setting('retired',[]).includes(a.space),'空间不可用');
  return lib.space(a.space);
}
// 授权只来自本机管理句柄。换发后旧令牌及旧 epoch 均无效，续传必须重新核准原设备和范围。
export function journalAccess(fleet){
  const leases=new Map();
  const close=()=>leases.clear();
  const find=token=>typeof token==='string'&&/^[a-f0-9]{64}$/.test(token)&&leases.get(hash(token));
  const accept=token=>find(token)?.expires>now();
  function grant({library,space,days,seconds,device='local',checkpoint}){
    requireOk(fleet.multi&&library&&space&&Array.isArray(days)&&days.length>0&&days.length<=31&&days.every(validDay)&&
      typeof device==='string'&&/^[\w-]{1,64}$/.test(device)&&Number.isInteger(seconds)&&seconds>=1&&seconds<=900,'需要限定库、空间、日期和有效期');
    const token=randomBytes(32).toString('hex'),epoch=uid(),expires=now()+seconds;
    const a={library,space,device,epoch,expires,generation:fleet.epoch,days:[...new Set(days)].sort()};
    requireOk(source(fleet,a).get('journal',{enabled:true}).enabled,'日记已关闭');
    a.scope=hash([library,space,a.days]);a.path=join(fleet.home,'journal-'+hash([library,space])+'.db');
    requireOk(checkpoint===undefined||existsSync(safeDB(a.path)),'缺少已授权的日记索引');
    journal(a,true,(db,stream,seq)=>{
      if(checkpoint!==undefined)validate(checkpoint,stream,seq);
      a.stream=stream;
      db.prepare('INSERT OR REPLACE INTO devices VALUES(?,?)').run(hash(device),hash(epoch));
    });
    for(const [k,v] of leases)if(v.device===device||v.expires<=now())leases.delete(k);
    const key=hash(token);leases.set(key,a);
    return {token,expires,cursor:{epoch,stream:a.stream,seq:checkpoint?.seq||0},revoke(){leases.delete(key)}};
  }
  function read(token,args){
    requireOk(accept(token)&&args&&Object.getPrototypeOf(args)===Object.prototype&&Object.keys(args).every(k=>k==='cursor'),'只允许读取已授权范围');
    const a=find(token),s=source(fleet,a),{cursor}=args;
    return journal(a,false,(db,stream,seq)=>{
      requireOk(stream===a.stream&&db.prepare('SELECT epoch FROM devices WHERE id=?').get(hash(a.device))?.epoch===hash(a.epoch),'授权已变化');
      if(cursor!==undefined){
        requireOk(cursor?.epoch===a.epoch,'游标不匹配');
        validate(cursor,stream,seq);
      }
      const before=s.one('PRAGMA data_version').data_version;
      s.db.exec('BEGIN');
      let result;
      try{result=publish(db,a,projection(s,a.days),cursor?.seq||0,seq)}
      finally{s.db.exec('ROLLBACK')}
      requireOk(before===s.one('PRAGMA data_version').data_version&&source(fleet,a)===s&&accept(token),'数据或授权变化，请重试');
      return result;
    });
  }
  return {accept,grant,read,close};
}

