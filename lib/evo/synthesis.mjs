import {hash,now,uid} from './db.mjs';
import {defaults} from './options.mjs';
import {methods} from './exchange.mjs';

import {combination,describe,candidates,steps,route} from './rules.mjs';
export {combination};
export function multiplier(code,values){
  const cols=combination(code);
  return cols?Number(cols.every(i=>values[i]===1)):values[Object.keys(methods).indexOf(code)]||0;
}
// 学习只读取前段错例的布尔特征。后段独立任务不参与候选生成，也不提供给模型。
// 会话编号不是独立样本。按原候选集合归组，避免重复会话进入留出集。
export const sampleId=r=>r.sample||hash(r.task);
// 同一交付来源、同题换陪选、同一正确项改写问法均不能跨阶段重复计分。
export const identities=r=>[sampleId(r),r.family,r.target].filter(Boolean);
export function distinct(rows,exclude=[]){
  const seen=new Set(exclude);
  return [...rows].sort((a,b)=>a.seq-b.seq).filter(r=>{
    const ids=identities(r);
    const fresh=ids.every(id=>!seen.has(id));
    for(const id of ids)seen.add(id);
    return fresh;
  });
}
export function synthesize(s,reports){
  const frozen=new Set(s.get('holdouts',[]));
  const samples=distinct(reports.filter(r=>!r.skill&&r.rows.length>=2&&r.rows[r.label]),frozen).slice(-48);
  if(samples.length<10)return;
  const train=samples.slice(0,Math.floor(samples.length*.6)),hold=samples.slice(train.length);
  let winner;
  for(const step of [.025,.06,.10])for(const code of candidates()){
    if(s.get('blocked:'+code))continue;
    let gain=0,loss=0;
    for(const {rows,label} of train){
      const cols=steps(code,rows.map(v=>v.slice(1)));
      const score=row=>row[0]+step*Number(cols.every(i=>row[i+1]===1));
      const best=rows.reduce((a,r,k)=>score(r)>score(rows[a])?k:a,0);
      if(best===label&&label!==0)gain++;
      if(best!==label&&label===0)loss++;
    }
    if(!loss&&gain>=2&&gain>(winner?.gain||0))winner={code,gain,step};
  }
  if(!winner)return;
  const {code,gain,step}=winner,condition=describe(code);
  const objective=diagnose(train).goals[0];
  const tasks=hold.map(sampleId),version=s.set('skill-rev',s.get('skill-rev',0)+1);
  const job={id:uid(),version,code,objective,goal:'减少遗漏「'+condition+'」的依据',hypothesis:route(code)?condition:'仅在全部条件成立时提升本库候选顺序。',
    at:now(),scope:s.id,risk:'普通可逆',permissions:[],tools:[],input:'候选特征',output:'本库排序',
    steps:[condition,'验证来源和当前版本','满足分支时调权 '+step],criteria:'独立任务有净改善且无退化，负反馈立即回滚',
    rollback:'恢复原始排序',budget:{seconds:5,tokens:64},state:'queued',assessed:now(),
    training:train.map(sampleId),step,gain,holdout:tasks};
  s.set('holdouts',[...s.get('holdouts',[]),...hold.flatMap(identities)].slice(-384));
  s.set('skill-queue',[job.id]);s.set('skill:'+job.id,job);
  s.log('synthesize',job.id,{code,version,training:train.length,hold:hold.length});return job;
}

// 以独立任务的失败分布和实际开销生成待验目标，不从用户正文拼接可执行代码。
export function diagnose(reports){
  const samples=distinct(reports.filter(x=>!x.skill)).slice(-48);
  const missed=samples.filter(x=>!x.hit).length;
  const needs=new Map();
  for(const x of samples){
    const stages=[x.label<0?'回查缺少依据的任务':!x.hit?'补回遗漏依据':!x.success?'复核任务完成条件':x.vote<0?'复核用户负反馈':null,
      x.ms>defaults.resources.queryTimeout?'检查超时和降级':null,x.tokens>4800?'缩减非必要上下文':null].filter(Boolean);
    for(const step of stages)needs.set(step,(needs.get(step)||0)+1);
  }
  const goals=[...needs.entries()].sort((a,b)=>b[1]-a[1]).map(([title,count])=>({title,count,target:count-1}));
  return {n:samples.length,missed,goals};
}
