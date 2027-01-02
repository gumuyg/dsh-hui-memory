import {mkdtempSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Library} from '../../lib/evo/db.mjs';
import {cardPreview,distill} from '../../lib/evo/brain.mjs';
import {remember} from '../../lib/evo/memory.mjs';
export const lab=t=>{
  const root=mkdtempSync(join(tmpdir(),'hui-rc-')),lib=new Library(join(root,'root'));
  t.after(async()=>{lib.close();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:120})});
  return {lib,root,s:lib.space()};
};
export function approvedCard(s,ids,topic){
  const {stamp}=cardPreview(s,ids,topic);
  return distill(s,ids,topic,{approve:true,stamp});
}
export function put(s,claim,body=claim,more={}){
  return remember(s,{kind:'fact',claim,body,...more},true).item;
}
export const ctx=(task,session='S')=>({workspace:'W',session,task});

// 用例显式提供空闲宿主和模型意见，生产入口必须由 DSH 自身绑定。
export function idleHost(s){
  s.gate={ready:()=>true};
  s.hostAI=async()=>({value:{decision:'verify',reason:'通过样本核验'},meta:{kind:'fixture'}});
}
