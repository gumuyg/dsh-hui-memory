import {hash,requireOk} from './db.mjs';
import {directive,fragment,requestOnly} from './meaning.mjs';
import {restricted} from './chronicle.mjs';
import {extractRules} from './extract.mjs';
import {settings} from './options.mjs';
import {evidencePreview} from './evidence.mjs';

function usable(s,p){
  if(!p||p.shared||p.truth==='inference'||p.truth==='disputed'||p.zone==='memory'||p.kind!=='passage'||!s.current(p)||p.conflict||s.disputed(p)||
    p.extra.unsafe||p.extra.reasoning||p.extra.format==='code'||fragment(p.body)||directive(p.body)||requestOnly(p.body)||
    restricted.test(p.body.normalize('NFKC'))||/^```|^~~~|^(?:思考过程|内部推理|工具返回)[：:]/mu.test(p.body))return false;
  const doc=s.item(p.source);
  return doc?.kind==='document'&&doc.zone===p.zone&&s.current(doc)&&!doc.conflict&&
    p.evidence.some(r=>r.id===doc.id&&s.sameEvidence(doc,r))&&doc.body.includes(p.body)&&
    !/<\s*\/?(?:think|thinking|analysis|reasoning)\b/iu.test(doc.body);
}

// 只读本地、可复验的原句。历史片段可能没有可靠说话人，不能据此猜测。
export function readEvidence(s,hits){
  const rows=[],seen=new Set();
  for(const {item:x} of hits){
    if(x.shared||!['passage','knowledge'].includes(x.kind)||x.conflict||!s.current(x)||s.disputed(x)||x.truth==='inference')continue;
    const p=x.kind==='passage'?x:s.item(x.source);
    if(!usable(s,p)||seen.has(p.id)||x.body.length>800)continue;
    const {quote,locator,tense,speaker}=evidencePreview(s,x);
    if(!p.body.includes(quote))continue;
    rows.push({id:x.id,version:x.version,quote,locator,tense,speaker:speaker.label,verified:false});
    seen.add(p.id);if(rows.length===3)break;
  }
  return rows;
}

// 旧版迁移片段使用 part: 前缀。每批重新查来源，过期预览不落库。
export function historyBatch(s,stamp){
  const run=()=>{
    requireOk(!s.library.setting('sources:'+s.id,[]).length,'跨空间读取保护中，不能批量提炼');
    const where="kind='passage' AND status='active' AND id LIKE 'part:%' AND NOT EXISTS "+
      "(SELECT 1 FROM state WHERE key='history-scan:'||items.id AND val=CAST(items.version AS TEXT))";
    const total=s.one('SELECT count(*) n FROM items WHERE '+where).n;
    const batch=s.list(where+' ORDER BY rowid LIMIT 24');
    if(!batch.length&&stamp===undefined)return {total,checked:0,eligible:0,skipped:0,stamp:null};
    const prior=new Set(),counts=new Map();
    for(const {pid,doc} of s.rows(`SELECT p.id pid,json_extract(p.data,'$.source') doc FROM items k
        JOIN items p ON p.id=json_extract(k.data,'$.source') WHERE k.kind='knowledge' AND p.kind='passage'`)){
      prior.add(pid);counts.set(doc,(counts.get(doc)||0)+1);
    }
    const cap=settings(s).docs.facts;
    const eligible=batch.filter(p=>!prior.has(p.id)&&(counts.get(p.source)||0)<cap&&usable(s,p));
    const plan={total,checked:batch.length,eligible:eligible.length,skipped:batch.length-eligible.length,
      stamp:hash([s.library.key,s.id,cap,total,batch.map(x=>[x.id,x.version]),eligible.map(x=>[x.id,s.item(x.source).version,counts.get(x.source)||0])])};
    if(stamp===undefined)return plan;
    requireOk(total&&plan.stamp===stamp,'历史资料已变化，请重新预览');
    let created=0;
    for(const p of eligible){
      const used=counts.get(p.source)||0;
      if(used>=cap)continue;
      const added=extractRules(s,p,cap-used);
      counts.set(p.source,used+added);created+=added;
    }
    for(const p of batch)s.set('history-scan:'+p.id,p.version);
    const result={...plan,created,remaining:total-batch.length};
    s.log('history-extract',s.id,result);
    return result;
  };
  return stamp===undefined?run():s.atomic(run);
}
