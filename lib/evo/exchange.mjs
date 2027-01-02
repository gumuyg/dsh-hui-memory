import {uid,now,requireOk} from './db.mjs';

import {describe} from './rules.mjs';
const method=code=>Object.hasOwn(methods,code)?methods[code]:describe(code)?['本库复验',describe(code)]:null;
// 跨物理库只交换固定词表中的方法编号。没有自由文本、实体、原始得分或证据字段。
export const methods={
  verify:['记忆核实','同等相关时优先高可信记录，先核对结论。'],
  source:['证据召回','优先有版本证据的记录，回答前核对出处。'],
  reflect:['反思纠偏','优先复查已核实的失败教训，避免重复错误。'],
  task:['任务拆解','先参考有依据的既往经历，再按可验证步骤执行。'],
  skill:['技能复用','优先同类知识，先确认适用条件，再复用方法。'],
  tool:['工具策略','优先参考工具使用证据，先确认权限及副作用。']
};
const read=s=>s.get('shares',[]);
export const jobAt=(s,id)=>s.get('skill:'+id);
function current(s,x){
  const j=jobAt(s,x.job);
  return s.get('growth',{enabled:true}).enabled&&!s.get('paused')&&x.expires>now()&&!x.revoked&&j&&!j.origin&&j.version===x.version&&j.code===x.code&&
    (x.failure?j.state==='rolled':j.state==='limited'&&j.until>now()&&j.uses<20&&s.get('auto',{mode:'ordinary'})?.mode==='ordinary'&&s.get('live')===j.id);
}
export function offer(s,{target,job,expires,level}){
  const lib=s.library,fleet=lib.fleet,j=jobAt(s,job);
  requireOk(fleet?.multi&&target!==lib.key&&fleet.select(target)&&s.id===lib.entry.space,'只允许指定另一个库');
  requireOk(Number.isSafeInteger(expires)&&expires>now()&&expires<=now()+604800&&['inspect','trial'].includes(level),'授权范围无效');
  return s.atomic(()=>{
    const x={id:uid(),job,target,expires,level,version:j?.version,code:j?.code,failure:j?.state==='rolled'};
    requireOk(current(s,x)&&method(x.code),'只允许本库已验收的方法或失败经验');
    s.set('shares',[...read(s).filter(a=>a.expires>now()&&!a.revoked),x]);
    s.log('share',x.id,{level,target,expires});return x;
  });
}
export function withdraw(s,id){
  return s.atomic(()=>{
    const list=read(s),x=list.find(v=>v.id===id);requireOk(x,'未知授权');
    x.revoked=true;s.set('shares',list);s.log('withdraw',id);return {ok:true};
  });
}
export function offers(s){
  const fleet=s.library.fleet,out=[];
  if(!fleet?.multi||s.id!==s.library.entry.space)return out;
  fleet.check();
  for(const [source,lib] of fleet.libs){
    if(lib===s.library)continue;
    const src=lib.space(lib.entry.space);
    for(const x of read(src))if(x.target===s.library.key&&current(src,x)){
      const {id,level,expires,version,code,failure}=x;
      out.push({id,source,level,expires,version,code,failure});
    }
  }
  return out;
}
export function authorized(s,j){
  return !j.origin||offers(s).some(x=>x.id===j.origin&&x.level==='trial'&&x.code===j.code&&x.version===j.sourceVersion);
}
export function borrow(s,id){
  const x=offers(s).find(x=>x.id===id&&x.level==='trial');
  requireOk(x,'未授权进行本地试验');
  return enqueue(s,x.code,x);
}
export function enqueue(s,code,x){
  const spec=method(code);requireOk(spec&&(Object.hasOwn(methods,code)||x&&authorized(s,{origin:x.id,code,sourceVersion:x.version})),'只允许受限策略');
  return s.atomic(()=>{
    requireOk(!s.get('skill-queue',[]).some(id=>jobAt(s,id).code===code),'已有同类待验任务');
    const version=s.set('skill-rev',s.get('skill-rev',0)+1);
    const job={id:uid(),version,code,state:'queued',at:now(),origin:x?.id,sourceVersion:x?.version,
      goal:spec[0],hypothesis:spec[1],scope:s.id,rollback:'恢复本空间的原始排序',failure:x?.failure};
    s.set('skill-queue',[...s.get('skill-queue',[]),job.id]);
    s.log('discover',job.id,{code,version});return s.set('skill:'+job.id,job);
  });
}

