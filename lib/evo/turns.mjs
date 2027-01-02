import {hash,now} from './db.mjs';
import {identityInfo,evidenceText} from './adaptive.mjs';

// 只保留本空间最近 24 个用户轮次的摘要，期望正文只在发往宿主前短暂存在。
function save(s,row){
  s.atomic(()=>s.set('turnReceipts',[row,...s.get('turnReceipts',[]).filter(r=>r.key!==row.key)].slice(0,24)));
}
export function stageTurn(s,sid,turn,frame,out,arrived){
  const {text:core,versions}=identityInfo(s,frame.coreBytes),runtime=evidenceText(s,frame);
  const row={key:hash([sid,turn]),at:now(),core:core?'待核实':frame.held?'预算不足':'无核准人格',
    runtime:runtime?'待核实':frame.reason||'无适用线索',
    snapshot:out.text?'待核实':arrived?'本会话已投':out.duplicate?'重复轮次':out.plan?.tokens===0?'无可用预算':
      out.fallback?.skipped?'预算不足':out.outcome==='evidence-only'?'仅有原文':'无适用记录',
    coreVersions:versions,counts:{},skipped:frame.skipped||0,session:sid.slice(-8),disabled:frame.disabled};
  for(const ref of [...frame.selected,...out.shown||[]]){
    const kind=s.item(ref.id)?.kind||'other';
    row.counts[kind]=(row.counts[kind]||0)+1;
  }
  save(s,row);
  return {row,core,runtime,snapshot:out.text,turn};
}
export function requestParts(options,turn){
  const texts=x=>typeof x==='string'?[x]:Array.isArray(x)?x.filter(b=>b?.type==='text').map(b=>b.text):[];
  const messages=options.messages||[];
  const i=messages.findLastIndex(m=>m.role==='user'&&m.source?.kind==='user');
  if(i<0||messages[i].id!==turn)return {system:[],runtime:[],snapshot:[]};
  const system=[...texts(options.system),...messages.filter(m=>m.role==='system'||m.role==='developer').flatMap(m=>texts(m.content))];
  const runtime=messages.slice(i+1).filter(m=>m.role==='user'&&m.source?.kind==='runtime-context').flatMap(m=>texts(m.content));
  const prior=messages[i-1];
  const snapshot=prior?.role==='user'&&prior.source?.kind==='hui-memory'&&prior.source.form==='snapshot'?texts(prior.content):[];
  return {system,runtime,snapshot};
}
export function verifyTurn(s,expected,parts){
  const {row,core,runtime,snapshot}=expected;
  const check=(blocks,body)=>blocks.some(t=>typeof t==='string'&&t.includes(body.trim()))?'已核实':'未核实';
  if(core)row.core=check(parts.system,core);
  if(runtime)row.runtime=check([...parts.runtime,...parts.system],runtime);
  if(snapshot)row.snapshot=check(parts.snapshot,snapshot);
  save(s,row);
}
