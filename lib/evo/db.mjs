import {safeDB,straight} from './safe.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync,existsSync } from 'node:fs';
import { join,resolve } from 'node:path';
import {indexHistory} from './chronicle.mjs';
import * as check from './validate.mjs';

export const now=()=>Math.floor(Date.now()/1000);
export const uid=()=>randomUUID();
export const hash=v=>createHash('sha256').update(typeof v==='string'?v:JSON.stringify(v)).digest('hex');
export const ref=(x,locator='')=>({id:x.id,version:x.version,locator});
export const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
export const requireOk=(ok,why)=>{if(!ok)throw Error(why)};
export function valid(type,o){
  const run=check[type];
  requireOk(run(o),type+' schema '+(run.errors?.[0]?.instancePath||'')+' '+(run.errors?.[0]?.message||''));
  return o;
}
export function tx(db,fn){
  const nested=db.isTransaction;
  if(nested)return fn();
  db.exec('BEGIN IMMEDIATE');
  try{const out=fn();requireOk(!out?.then,'同步事务中禁止网络请求');db.exec('COMMIT');return out}
  catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
}
function open(file,readonly=false){
  const db=new DatabaseSync(safeDB(file),{readOnly:readonly});
  db.exec('PRAGMA busy_timeout=3500;PRAGMA foreign_keys=ON;PRAGMA cache_size=-4096');
  if(!readonly)db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL');
  return db;
}
const ddl=`
CREATE TABLE identity(id TEXT PRIMARY KEY);
CREATE TABLE items(
  id TEXT PRIMARY KEY,data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id')=id),
  digest TEXT NOT NULL,kind AS (json_extract(data,'$.kind')) STORED,version AS (json_extract(data,'$.version')) STORED,
  status AS (json_extract(data,'$.status')) STORED,at AS (json_extract(data,'$.at')) STORED);
CREATE INDEX item_kind ON items(kind,status,at DESC);
CREATE INDEX item_time ON items(at DESC);
CREATE INDEX settle ON items(json_extract(data,'$.lastSettle'));
CREATE INDEX item_claim ON items(kind,json_extract(data,'$.claim'));
CREATE INDEX item_source ON items(json_extract(data,'$.source'));
CREATE INDEX item_hash ON items(digest);
CREATE TABLE versions(id,version INTEGER,data TEXT,reason,ts INTEGER,PRIMARY KEY(id,version));
CREATE VIRTUAL TABLE words USING fts5(tokens,tokenize='unicode61');
CREATE TABLE edges(src TEXT,dst TEXT,kind TEXT,w REAL CHECK(w BETWEEN 0 AND 1),evidence TEXT,at INTEGER,
 PRIMARY KEY(src,dst,kind),FOREIGN KEY(src) REFERENCES items(id),FOREIGN KEY(dst) REFERENCES items(id));
CREATE INDEX edge_target ON edges(dst);
CREATE TABLE graph_revision(n INTEGER);
INSERT INTO graph_revision VALUES(0);
CREATE TRIGGER graph_new AFTER INSERT ON items BEGIN UPDATE graph_revision SET n=n+1; END;
CREATE TRIGGER graph_mod AFTER UPDATE ON items BEGIN UPDATE graph_revision SET n=n+1; END;
CREATE TRIGGER link_new AFTER INSERT ON edges BEGIN UPDATE graph_revision SET n=n+1; END;
CREATE TRIGGER link_mod AFTER UPDATE ON edges BEGIN UPDATE graph_revision SET n=n+1; END;
CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,payload TEXT);
CREATE TABLE plans(id TEXT PRIMARY KEY,data TEXT);
CREATE TABLE audit(seq INTEGER PRIMARY KEY,at INTEGER,op,target,details TEXT);
CREATE TABLE grants(id TEXT PRIMARY KEY,reader,scope,expires INTEGER,revoked INTEGER,refs TEXT);
CREATE TABLE state(key TEXT PRIMARY KEY,val TEXT);
CREATE TABLE deliveries(session TEXT PRIMARY KEY,at INTEGER,shown TEXT);
CREATE TABLE feedback(task,object,version,source,signal REAL,at INTEGER,settled INTEGER DEFAULT 0,PRIMARY KEY(task,object));
CREATE TABLE vectors(generation,id,stamp,vec BLOB,PRIMARY KEY(generation,id));
CREATE TABLE builds(id TEXT PRIMARY KEY,profile TEXT,total INTEGER,failed INTEGER,phase TEXT,at INTEGER);
CREATE TABLE legacy(tbl,rowkey,data TEXT,PRIMARY KEY(tbl,rowkey));
PRAGMA user_version=1;`;

const segmenter=new Intl.Segmenter('zh-CN',{granularity:'word'});
export function terms(text) {
  const set=new Set();
  for(const [w] of String(text).normalize('NFKC').toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z0-9_]+/gu)){
    if(/^[a-z0-9_]/.test(w)||w.length===1)set.add(w);
    else{
      for(const word of segmenter.segment(w))if(word.isWordLike&&word.segment.length>2)set.add(word.segment);
      const han=Array.from(w);
      for(let i=1;i<han.length;i++)set.add(han[i-1]+han[i]);
    }
  }
  return [...set];
}
export function available(x,t=now()){
  return !!x && !['pending','archived','superseded'].includes(x.status) && (x.until===null||x.until>t) && x.at<=t;
}
export class Space {
  #stmts=new Map();
  constructor(file,id,{fresh=false,readonly=false}={}){
    requireOk(fresh!==existsSync(file),'空间文件状态异常');
    this.db=open(file,readonly);this.id=id;this.file=file;
    if(fresh)tx(this.db,()=>{this.db.exec(ddl);this.run('INSERT INTO identity VALUES(?)',id)});
    requireOk(this.one('pragma user_version').user_version===1&&this.one('SELECT id FROM identity').id===id,'空间或格式不符');
    if(!readonly)indexHistory(this);
    if(!readonly&&!this.one("SELECT 1 FROM sqlite_master WHERE name='graph_delta'")){
      this.atomic(()=>{
        this.db.exec(`CREATE TABLE IF NOT EXISTS graph_delta(seq INTEGER PRIMARY KEY AUTOINCREMENT,src,dst,kind);
          CREATE TRIGGER IF NOT EXISTS delta_cap AFTER INSERT ON graph_delta BEGIN
            DELETE FROM graph_delta WHERE seq<=new.seq-4096;
          END;`);
        for(const table of ['items','edges'])for(const op of ['INSERT','UPDATE']){
          const values=table==='items'?'NEW.id,NULL,NULL':'NEW.src,NEW.dst,NEW.kind';
          this.db.exec(`CREATE TRIGGER IF NOT EXISTS delta_${table}_${op} AFTER ${op} ON ${table} BEGIN
            INSERT INTO graph_delta(src,dst,kind) VALUES(${values}); END;`);
        }
      });
    }
  }
  stmt(sql){if(!this.#stmts.has(sql))this.#stmts.set(sql,this.db.prepare(sql));return this.#stmts.get(sql)}
  one(sql,...params){return this.stmt(sql).get(...params)}
  rows(sql,...params){return this.stmt(sql).all(...params)}
  run(sql,...params){return this.stmt(sql).run(...params)}
  atomic(fn){this.library?.fleet?.check();return tx(this.db,fn)}
  get(key,def=null){const row=this.one('SELECT val FROM state WHERE key=?',key);return row?JSON.parse(row.val):def}
  set(key,val){this.run('INSERT OR REPLACE INTO state VALUES(?,?)',key,JSON.stringify(val));return val}
  log(op,target,details={}){this.run('INSERT INTO audit(at,op,target,details) VALUES(?,?,?,?)',now(),op,target,JSON.stringify(details))}
  item(id,version=null){
    const row=version==null?this.one('SELECT data FROM items WHERE id=?',id):this.one('SELECT data FROM versions WHERE id=? AND version=?',id,version);
    return row?JSON.parse(row.data):null;
  }
  list(where='1',...args){return this.rows('SELECT data FROM items WHERE '+where,...args).map(r=>JSON.parse(r.data))}
  event(module,type,obj,result={},task='',key=uid(),time=now()){
    const event=valid('event',{id:key,space:this.id,module,type,at:time,object:obj?.id||this.id,version:obj?.version||0,
      evidence:obj?.evidence||[],confidence:obj?.confidence??1,result,task});
    return this.run('INSERT INTO events(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING',key,JSON.stringify(event)).changes;
  }
  add(input,reason='create'){
    const t=now();
    const x={id:uid(),kind:'fact',claim:'',body:'',truth:'reported',at:t,source:'operator',evidence:[],confidence:.7,importance:.5,
      strength:.55,until:null,status:'active',conflict:false,replaces:null,zone:'memory',lastSettle:t,uses:0,extra:{},...input,
      recorded:input.recorded??t,space:this.id,version:1};
    return this.write(x,reason);
  }
  update(id,version,patch,reason){
    return this.atomic(()=>{
      const cur=this.item(id);
      requireOk(cur&&cur.version===version,'对象版本已变化');
      return this.write({...cur,...patch,id,space:this.id,version:version+1},reason,cur);
    });
  }
  write(x,reason,prev=null){
    valid('memory',x);
    return this.atomic(()=>{
      for(const r of x.evidence)requireOk(r.id!==x.id&&this.item(r.id,r.version),'证据缺失');
      const data=JSON.stringify(x),digest=hash(x.body);
      const textChanged=!prev||prev.body!==x.body||prev.claim!==x.claim;
      let row;
      if(prev)row=this.one('UPDATE items SET data=?,digest=? WHERE id=? AND version=? RETURNING rowid',data,digest,x.id,prev.version);
      else row=this.one('INSERT INTO items(id,data,digest) VALUES(?,?,?) RETURNING rowid',x.id,data,digest);
      requireOk(row,'过期写入');
      if(textChanged){
        if(prev)this.run('DELETE FROM words WHERE rowid=?',row.rowid);
        const text=x.kind==='document'?x.claim:x.claim+' '+x.body;
        this.run('INSERT INTO words(rowid,tokens) VALUES(?,?)',row.rowid,terms(text).join(' '));
      }
      this.run('INSERT INTO versions VALUES(?,?,?,?,?)',x.id,x.version,data,reason,now());
      return x;
    });
  }
  link(src,dst,kind,w,proof=[],at=now()){
    requireOk(src!==dst&&Number.isFinite(w)&&kind.length,'关系无效');
    for(const r of proof)requireOk(this.item(r.id,r.version),'关系证据不存在');
    this.run('INSERT OR REPLACE INTO edges VALUES(?,?,?,?,?,?)',src,dst,kind,w,JSON.stringify(proof),at);
  }
  disputed(x,depth=0){
    if(!x||depth>=16||x.conflict||x.truth==='disputed')return true;
    if(x.zone==='memory')return false;
    if(x.kind==='passage'&&this.one("SELECT 1 FROM items WHERE kind='knowledge' AND json_extract(data,'$.source')=? AND status='active' AND (json_extract(data,'$.truth')='inference' OR json_extract(data,'$.extra.scope.tense') IN ('past','future') OR at>? OR json_extract(data,'$.until')<=?) LIMIT 1",x.id,now(),now()))return true;
    if(x.kind==='passage')return !!this.one("SELECT 1 FROM items WHERE json_extract(data,'$.source')=? AND status='active' AND json_extract(data,'$.conflict')=1 LIMIT 1",x.id);
    return x.evidence.some(p=>this.disputed(this.item(p.id),depth+1));
  }
  reviewDigest(x){
    return hash([x.space,x.id,x.kind,x.claim,x.body,x.truth,x.zone,x.until,x.extra.scope,x.extra.historical,x.evidence]);
  }
  approval(x){
    const r=this.get('approved:'+x.id);
    return r&&r.digest===this.reviewDigest(x)&&this.sameEvidence(x,r)?r:null;
  }
  approveVersion(x,action,actor='workbench',grant=null){
    const r={...ref(x),library:this.library.key||'local',space:this.id,digest:this.reviewDigest(x),actor,action,grant,at:now()};
    this.set('approved:'+x.id,r);
    this.log('approval',x.id,r);
    return x;
  }
  current(x,t=now(),seen=new Set()){
    if(!available(x,t)||seen.has(x.id)||seen.size>=16)return false;
    if(x.zone==='memory'&&x.kind==='card'&&x.source==='extract'&&!this.approval(x))return false;
    if(!x.evidence.length)return true;
    const next=new Set(seen);next.add(x.id);
    return x.evidence.every(r=>{
      const e=this.item(r.id);
      return this.sameEvidence(e,r)&&!e.conflict&&this.current(e,t,next);
    });
  }
  sameEvidence(x,r){
    if(!x||x.id!==r.id||r.version>x.version)return false;
    if(x.version===r.version)return true;
    return !this.one("SELECT 1 FROM versions WHERE id=? AND version>? AND reason NOT IN ('settle','classify','relocate') LIMIT 1",x.id,r.version);
  }
  close(){this.closeGraph?.();this.onClose?.();this.db.close()}
}
const idOK=id=>typeof id==='string'&&/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,127}$/u.test(id);
export class Library {
  constructor(home){
    this.home=straight(resolve(home));mkdirSync(this.home,{recursive:true});
    this.db=open(join(this.home,'registry.db'));
    this.db.exec(`CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,created INTEGER);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,data TEXT);`);
    this.pool=new Map();
    if(!this.info('default'))this.create('default','主记忆');
  }
  info(id){return this.db.prepare('SELECT * FROM spaces WHERE id=?').get(id)}
  all(){return this.db.prepare('SELECT * FROM spaces ORDER BY created,id').all()}
  path(id){requireOk(idOK(id),'空间编号不合法');return join(this.home,'space-'+hash(id)+'.db')}
  create(id,name=id){
    requireOk(idOK(id)&&typeof name==='string'&&name.trim()&&name.length<=100,'无效空间');
    return tx(this.db,()=>{
      requireOk(!this.info(id)&&!this.setting('inactiveSpaces',[]).includes(id),'空间已存在或已退役');
      const s=new Space(this.path(id),id,{fresh:true});
      s.close();
      this.db.prepare('INSERT INTO spaces VALUES(?,?,?)').run(id,name,now());
      return this.info(id);
    });
  }
  space(id='default'){
    requireOk(this.info(id),'未知空间');
    const s=this.pool.get(id)||new Space(this.path(id),id);
    s.library=this;this.pool.delete(id);this.pool.set(id,s);
    return s;
  }
  setting(key,def){const r=this.db.prepare('SELECT data FROM settings WHERE key=?').get(key);return r?JSON.parse(r.data):def}
  save(key,v){this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,JSON.stringify(v));return v}
  // 仅在操作结束后清退空闲空间，进行中的嵌入/构建仍持有连接。
  trim(keep=6){
    for(const [id,s] of this.pool){
      if(this.pool.size<=keep)break;
      if(!s.busy&&!s.db.isTransaction&&id!=='default'){s.close();this.pool.delete(id)}
    }
  }
  close(){for(const s of this.pool.values())s.close();this.pool.clear();this.db.close()}
}


