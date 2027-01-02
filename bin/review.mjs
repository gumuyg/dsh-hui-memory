#!/usr/bin/env node
import {safeError} from '../lib/evo/safe.mjs';
import {pendingReview} from '../lib/evo/receipts.mjs';
import {resolve,basename} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {Library,requireOk} from '../lib/evo/db.mjs';
import {migrationPlan,migrate,rollback,backup,restore} from '../lib/evo/migration.mjs';
import {Fleet,initialize} from '../lib/evo/fleet.mjs';
import {serve} from '../lib/evo/http.mjs';
import {rebuild} from '../lib/evo/vectors.mjs';
const [cmd='help',a,b,c,d,e,f,g,h]=process.argv.slice(2);
const show=x=>console.log(JSON.stringify(x,null,2));
const help='潮汐 · 审核版\n node bin/review.mjs start <独立双库目录>\n node bin/review.mjs serve <新目录或已有审核库> [端口]\n plan <旧库离线副本> | migrate <副本> <新目录> <planId> [源工作区] [会话头 JSON] [上次历史库] [人工审批清单] [核准摘要] | rollback <迁移目录> <新文件> <现用候选库>\n backup <审核库> <新目录> | restore <备份> <新目录> | vectors <审核库副本> [空间]';
try{
  if(cmd==='help')console.log(help);
  else if(cmd==='demo'||cmd==='start'&&!existsSync(resolve(a,'hub.json'))){
    initialize(resolve(a),['project','role'].map(id=>({id,name:id==='role'?'Role':'Project',workspace:resolve(a,'work',id)})));
    if(cmd==='demo')show({ok:true});
  }
  else if(cmd==='plan')show(migrationPlan(a));
  else if(cmd==='migrate')show(migrate(a,b,c,{workspace:d,approval:g?JSON.parse(readFileSync(g,'utf8')):undefined,approvalHash:h,review:pendingReview(f),sessions:e?JSON.parse(readFileSync(e,'utf8')):[]}));
  else if(cmd==='rollback')show(rollback(a,b,c));
  else if(cmd==='restore')show(restore(a,b));
  if(['start','serve','backup','vectors'].includes(cmd)){
    requireOk(a,help);
    const home=resolve(a);
    const multi=['start','serve'].includes(cmd)&&existsSync(resolve(home,'hub.json'));
    requireOk(multi||basename(home)!=='.hui'&&(!existsSync(home)?cmd==='serve':existsSync(resolve(home,'registry.db'))),'请指定独立的新目录或审核版数据目录');
    const lib=multi?new Fleet(home):new Library(home);
    if(cmd==='serve'||cmd==='start'){
      const {url,server}=await serve(lib,Number(b||0));
      console.log(url);
      process.once('SIGINT',()=>server.close(()=>lib.close()));
    }else try{
      if(cmd==='backup')show(backup(lib,b));
      else show(await rebuild(lib.space(b||'default'),{progress:show}));
    }finally{lib.close()}
  }else requireOk(['help','demo','plan','migrate','rollback','restore'].includes(cmd),help);
}catch(e){console.error(safeError(e));process.exitCode=1}

