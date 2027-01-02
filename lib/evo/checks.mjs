import {now,available} from './db.mjs';
import {primary} from './memory.mjs';

export function canPerform(s,x,action,version){
  if(!x||x.version!==version)return '对象不存在或版本已变化，请刷新';
  if(action==='correct'&&x.status==='pending')return '待核记录请先确认，不能直接更正';
  if(action==='correct'||action==='core')return s.current(x)&&!s.disputed(x)?'':'原始证据已失效';
  if(!['confirm','ratify','approve-card'].includes(action))return '不支持的审核动作';
  if(x.zone!=='memory'||x.extra.stage||x.conflict||x.truth==='disputed'||x.at>now()||x.until!=null&&x.until<=now())return '来源冲突、已到期或不属于本地记忆';
  if(action==='approve-card')return x.kind==='card'&&x.source==='extract'&&(x.status==='pending'||available(x))?'':'当前版本无法核准';
  if(!primary.includes(x.kind))return '仅能修正本地记忆';
  if(action==='confirm'){
    if(x.status!=='pending')return '请先核对待核状态及依据';
    if(!x.evidence.length)return '';
    // 从证据提炼的待核候选带依据；确认前依据必须仍有效，不能拿已更新/撤回的原文背书。
    return x.extra?.fromEvidence&&x.evidence.every(r=>{
      const e=s.item(r.id);
      return e&&s.current(e)&&!e.conflict&&s.sameEvidence(e,r);
    })?'':'请先核对待核状态及依据';
  }
  return x.source==='reviewer'&&x.truth!=='inference'&&s.current(x)&&!s.approval(x)?'':'当前记录不可追认';
}
