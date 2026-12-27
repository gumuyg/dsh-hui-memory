import {resolve} from 'node:path';
import {hash,requireOk} from './db.mjs';

export const workspaceKey=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);

// 仅供离线迁移。审批清单和独立留存的摘要同时提供，任何证据过期均中止整次发布。
export function decisions(db,plan,{approval:a,approvalHash,workspace,review=[],sessions=[]}){
  const moves=new Map(),docs=new Map(),reviews=new Map(),inactive=[];
  const result={moves,docs,reviews,inactive};
  if(!a&&!approvalHash)return result;
  requireOk(a&&hash(a)===approvalHash,'审批清单摘要不符');
  requireOk(a.sha256===plan.sha256,'审批快照已变化');
  requireOk(workspace&&a.workspace&&workspaceKey(workspace)===workspaceKey(a.workspace),'审批工作区不符');
  const one=(sql,...params)=>db.prepare(sql).get(...params);
  function check(x){
    const r=one('SELECT * FROM receipts WHERE id=?',x.seq);
    requireOk(r&&!r.dry_run&&hash(r)===x.digest&&x.reason&&x.proof,'审批回执或证据已变化');
    return r;
  }
  function unit(x,id){
    const u=one('SELECT * FROM units WHERE id=?',id);
    requireOk(u?.space_id==='default'&&x.unitHash===hash(u)&&hash(u.body)===x.bodySha,'记忆原文、状态或归属变化');
    return u;
  }
  const pending=new Map(review.map(x=>[x.seq,x.digest]));
  for(const x of a.moves){
    const r=check(x),o=JSON.parse(r.after_json);
    requireOk(pending.get(x.seq)===x.digest&&!moves.has(x.seq)&&r.space_id==='unknown'&&r.at===x.at&&
      r.target===x.target&&x.from&&x.from!=='default','仅允许唯一、已冻结的旧空间回执');
    if(r.op==='create'){
      const u=unit(x,r.target);
      requireOk(x.from===o.space&&u.created_at===r.at&&a.consolidation?.sha256&&hash(a.consolidation)===x.proof,'旧空间归并证据不符');
    }else{
      const ev=x.evidence;
      requireOk(r.op==='space-import'&&r.target===x.from&&ev?.sid===o.session&&hash(ev)===x.proof,'导入证据不符');
      const d=one('SELECT * FROM documents WHERE id=?',x.doc);
      const before=one('SELECT * FROM receipts WHERE id=?',ev.start),after=one('SELECT * FROM receipts WHERE id=?',ev.del);
      const heads=sessions.filter(h=>h.id===ev.sid);
      requireOk(heads.length&&heads.every(h=>h.cwd&&workspaceKey(h.cwd)===workspaceKey(workspace))&&
        one("SELECT 1 FROM documents WHERE sid=? AND space_id='default'",ev.sid)&&
        one("SELECT 1 FROM segments WHERE sid=? AND space_id='default'",ev.sid)&&
        !one("SELECT 1 FROM segments WHERE sid=? AND space_id IS NOT 'default'",ev.sid)&&
        !one("SELECT 1 FROM documents WHERE sid=? AND space_id IS NOT 'default'",ev.sid),'原会话绑定不唯一');
      requireOk(d&&hash(d)===x.docHash&&d.source==='session:'+ev.sid&&d.sha===x.bodySha&&d.space_id===x.from&&
        before?.op==='space-create'&&before.target===x.from&&hash(before)===ev.createHash&&before.at<=r.at&&
        after?.op==='space-delete'&&after.target===x.from&&hash(after)===ev.deleteHash&&after.at>=r.at&&
        JSON.parse(after.before_json).units===0&&!one('SELECT 1 FROM spaces WHERE id=?',x.from)&&
        !one('SELECT 1 FROM units WHERE space_id=?',x.from)&&!one('SELECT 1 FROM documents WHERE space_id=? AND id<>?',x.from,d.id)&&
        !docs.has(d.id),'旧空间已复用或导入删除时间线变化');
      docs.set(d.id,x);inactive.push(x.from);
    }
    moves.set(x.seq,x);
  }
  const open=a.reviews.length?db.prepare('SELECT * FROM conflicts WHERE resolved=0').all():[];
  for(const x of a.reviews){
    const r=check(x),u=unit(x,x.id);
    requireOk(r.op==='create'&&r.target===u.id&&!reviews.has(u.id)&&x.evidence&&hash(x.evidence)===x.proof&&
      ['live','fixed'].includes(u.status)&&!u.superseded_by&&!u.invalid_at,'不能解除该记忆的保护');
    const edges=open.filter(e=>[e.a_unit,e.b_unit].includes(x.id));
    if(x.pairHash){
      requireOk(edges.length===1&&hash(edges[0])===x.pairHash&&!u.needs_review&&!x.body&&!x.claim,'冲突状态变化');
    }else{
      requireOk(!edges.length&&u.needs_review===1&&u.needs_review_reason==='persona_fact_conflict'&&x.historical===true&&
        x.evidence.authorized===true&&x.evidence.current===false&&x.body&&x.claim,'历史修订缺少证据');
    }
    reviews.set(u.id,x);
  }
  for(const e of open)if(reviews.has(e.a_unit)||reviews.has(e.b_unit))
    requireOk(reviews.has(e.a_unit)&&reviews.has(e.b_unit),'需要成对核实冲突');
  return result;
}

// 只有同源、同一语境、同一版本且完整内容和分段均一致的已存资料才折叠。原行照常归档。
export function equivalent(a,b,parts,other){
  return !!a.sha&&!!a.source&&a.space_id!==b.space_id&&b.space_id==='default'&&
    ['source','sha','title','origin','sid','version','archived','superseded_by','occurred_at','bytes'].every(k=>a[k]===b[k])&&
    parts.length>0&&parts.length===other.length&&parts.every((x,i)=>x.ord===other[i].ord&&x.text===other[i].text&&x.archived===other[i].archived);
}

