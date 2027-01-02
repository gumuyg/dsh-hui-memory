import {hash,now,ref,terms} from './db.mjs';
import {settings} from './options.mjs';
import { evidenceText } from './adaptive.mjs';
import {independent,multi,normalize} from './meaning.mjs';
import {restricted} from './chronicle.mjs';
import {shared,primary} from './memory.mjs';
import {budget} from './growth.mjs';

const CORRECTION_RE=/(?:不对|不是(?:这个|这样|那个|这版)|记错了|搞错了|弄错了|说错了|写错了|理解错了|弄混了|搞混了|有误|不准确|已经改(?:成|为|了)|已变更为|不再是|早就不是|并非如此|纠正一下|更正一下)/u;
const REASK_RE=/(?:再问一次|重新查|再查一下|还是没找到|没回答|刚才问的|到底是什么|重新确认)/u;
const SUPPLEMENT_RE=/(?:我指的是|我说的是|具体是指|准确说是|补充说明|补充一下|注意是)/u;
const FORMAT_NOISE_RE=/^\s*(?:请|帮我)?(?:不要|不得|禁止|无需)(?:输出|使用|添加|写|带)(?:代码|标题|序号|列表|标点|解释|多余)/u;
const STOP_WORDS=/^(?:请问|什么|怎么|如何|可以|一下|这个|那个|还是|已经|不是|不对|没有|帮我|告诉|查询|需要|现在|当前)$/u;

function freeze(value){
  if(!value||typeof value!=='object'||Object.isFrozen(value))return value;
  for(const v of Object.values(value))freeze(v);
  return Object.freeze(value);
}

function safeTitle(claim){
  const text=String(claim||'').replace(/\s+/gu,' ').trim();
  return text.length>28?text.slice(0,28)+'…':text||'未命名记录';
}

export function topicHashes(s,text){
  const clean=String(text||'').normalize('NFKC');
  if(!clean.trim())return [];
  const out=[];
  for(const w of terms(clean.slice(0,360))){
    if(w.length<2||STOP_WORDS.test(w))continue;
    out.push(hash([s.id,w]).slice(0,12));
    if(out.length>=32)break;
  }
  return [...new Set(out)];
}

function withdrawnAncestry(s,x,seen=new Set()){
  if(!x||seen.has(x.id)||seen.size>=16)return true;
  if(x.status==='archived')return true;
  if(!x.evidence?.length)return false;
  const next=new Set(seen);next.add(x.id);
  return x.evidence.some(r=>{
    const parent=s.item(r.id);
    return !parent||withdrawnAncestry(s,parent,next);
  });
}

function activeSharedMap(s){
  const map=new Map();
  if(!s?.library)return map;
  try{
    for(const x of shared(s,true)){
      map.set(x.space+'/'+x.id,x);
    }
  }catch{/* 跨空间离线或不可读时按无授权处理 */}
  return map;
}

export function turnDigest(s,{turn,tid='',text='',out={},frame=null,plan=null}={}){
  const clean=String(text||'').normalize('NFKC');
  if(!s||!turn||!clean.trim()||restricted.test(clean))return null;
  const map=new Map();
  for(const r of out?.shown||[]){
    if(r?.id&&Number.isInteger(r.version))map.set(r.id,{id:r.id,version:r.version});
  }
  const hasClues=frame?.selected?.length&&evidenceText(s,frame);
  if(hasClues){
    for(const r of frame.selected){
      if(r?.id&&Number.isInteger(r.version)&&!map.has(r.id))map.set(r.id,{id:r.id,version:r.version});
    }
  }
  const sharedRefs=out.sharedRefs?.slice(0,4)||[];
  const refs=[...map.values()].slice(0,8);
  const budgetZero=!(plan?.free>0&&plan?.tokens>0);
  const degraded=!!out?.fallback?.vector;
  const coreHeld=!!frame?.held;
  return {
    turn:String(turn),
    tid:String(tid||out?.task||''),
    at:now(),
    termHashes:topicHashes(s,clean),
    refs,
    sharedRefs,
    miss:!refs.length&&!sharedRefs.length&&!budgetZero&&!degraded&&out.outcome!=='evidence-only',
    env:{budgetZero,degraded,coreHeld}
  };
}

// 宿主隐式弱信号仅记录去正文的待核线索，不改写记忆、权重、反馈表或试验样本。
export function observeSignal(s,{sid,turn,text,prior,temporary=false,at=now()}={}){
  if(!s||!sid||!turn||!prior||prior.turn===String(turn))return null;
  if(temporary||s.get('paused')||!s.get('collect',true)||!budget(s).enabled)return null;
  if(typeof text!=='string'||!text.trim()||text.length>8000)return null;
  if(at<prior.at||at-prior.at>1800)return null;
  const clean=text.normalize('NFKC');
  if(restricted.test(clean)||independent(clean)||FORMAT_NOISE_RE.test(clean))return null;

  const curHashes=topicHashes(s,clean),curSet=new Set(curHashes);
  const priorHashes=Array.isArray(prior.termHashes)?prior.termHashes:[];
  const overlap=priorHashes.filter(h=>curSet.has(h)).length;
  const union=new Set([...priorHashes,...curHashes]).size||1;
  const jaccard=overlap/union;

  const liveLocal=[];
  for(const r of prior.refs||[]){
    const x=s.item(r.id);
    if(!x||!s.sameEvidence(x,r)||!s.current(x,at)||withdrawnAncestry(s,x))continue;
    const itemHashes=topicHashes(s,x.claim+' '+x.body.slice(0,240));
    liveLocal.push({id:r.id,version:r.version,hit:itemHashes.some(h=>curSet.has(h))});
  }
  const sharedPool=prior.sharedRefs?.length?activeSharedMap(s):new Map();
  const liveShared=[];
  for(const r of prior.sharedRefs||[]){
    const x=sharedPool.get(r.space+'/'+r.id);
    if(!x||x.version!==r.version)continue;
    const itemHashes=topicHashes(s,x.claim+' '+x.body.slice(0,240));
    liveShared.push({space:r.space,id:r.id,version:r.version,hit:itemHashes.some(h=>curSet.has(h))});
  }

  const matchedLocal=liveLocal.filter(r=>r.hit);
  const matchedShared=liveShared.filter(r=>r.hit);
  const envLimited=!!(prior.env?.budgetZero||prior.env?.degraded||prior.env?.coreHeld);
  let kind=null,pickedLocal=[],pickedShared=[];

  if(CORRECTION_RE.test(clean)&&(matchedLocal.length||matchedShared.length)){
    kind='correction';
    pickedLocal=matchedLocal;
    pickedShared=matchedShared;
  }else if((overlap>=2&&(jaccard>=.34||prior.miss||envLimited))||(REASK_RE.test(clean)&&(overlap>=1||prior.miss||envLimited))){
    kind='repeat';
    pickedLocal=matchedLocal.length?matchedLocal:liveLocal.slice(0,3);
    pickedShared=matchedShared.length?matchedShared:(matchedLocal.length?[]:liveShared.slice(0,2));
  }else if(SUPPLEMENT_RE.test(clean)&&(overlap>=1||matchedLocal.length||matchedShared.length)){
    kind='supplement';
    pickedLocal=matchedLocal.length?matchedLocal:liveLocal.slice(0,2);
    pickedShared=matchedShared.length?matchedShared:(matchedLocal.length?[]:liveShared.slice(0,2));
  }
  if(!kind)return null;

  const id=hash([String(sid),String(turn),kind]).slice(0,24);
  return s.atomic(()=>{
    const list=s.get('weak-signals',[]);
    if(list.some(x=>x.id===id))return null;
    const entry={
      id,
      kind,
      at,
      session:hash(['session',s.id,String(sid)]).slice(0,16),
      task:String(prior.tid||''),
      hadRefs:Boolean((prior.refs?.length||0)+(prior.sharedRefs?.length||0)),
      refs:pickedLocal.map(({id:oid,version})=>({id:oid,version})),
      sharedRefs:pickedShared.map(({space,id:oid,version})=>({space,id:oid,version})),
      overlap,
      miss:!!prior.miss,
      env:{
        budgetZero:!!prior.env?.budgetZero,
        degraded:!!prior.env?.degraded,
        coreHeld:!!prior.env?.coreHeld
      }
    };
    s.set('weak-signals',[...list.slice(-47),entry]);
    return entry;
  });
}

function activeConflictGroups(s,t){
  const items=s.list("json_extract(data,'$.zone')='memory' AND status IN ('active','fixed','deep','pending') ORDER BY at DESC LIMIT 400")
    .filter(x=>!withdrawnAncestry(s,x)&&primary.includes(x.kind));
  const buckets=new Map();
  for(const x of items){
    const key=x.kind+':'+normalize(x.claim);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(x);
  }
  const groups=[];
  for(const [key,peers] of buckets){
    const explicit=peers.some(x=>x.conflict||x.truth==='disputed');
    const currentPeers=peers.filter(x=>s.current(x,t));
    const overlap=!multi(peers[0].claim)&&currentPeers.length>=2&&
      currentPeers.some((a,i)=>currentPeers.slice(i+1).some(b=>(a.until??Infinity)>b.at&&(b.until??Infinity)>a.at&&normalize(a.body)!==normalize(b.body)));
    if(!explicit&&!overlap)continue;
    const picked=explicit?peers:currentPeers;
    groups.push({key:hash(key),refs:picked.slice(0,4).map(x=>ref(x))});
    if(groups.length>=6)break;
  }
  return groups;
}

function expiredOrDrifted(s,t){
  const out=[];
  const rows=s.list("json_extract(data,'$.zone')='memory' AND status IN ('active','fixed') ORDER BY at DESC LIMIT 300");
  for(const x of rows){
    if(withdrawnAncestry(s,x))continue;
    const end=x.until??x.extra?.scope?.end??null;
    if(end!==null&&end<=t){
      out.push({ref:ref(x),mode:'expired'});
    }else if(x.kind==='card'&&x.evidence.length>0&&!s.current(x,t)){
      const nonWithdrawn=x.evidence.some(r=>{const p=s.item(r.id);return p&&!withdrawnAncestry(s,p)});
      if(nonWithdrawn)out.push({ref:ref(x),mode:'drifted'});
    }
    if(out.length>=6)break;
  }
  return out;
}

function isolatedMemories(s,t){
  const out=[];
  const rows=s.list("json_extract(data,'$.zone')='memory' AND kind IN ('fact','preference','experience','lesson','knowledge') AND status IN ('active','fixed') ORDER BY json_extract(data,'$.importance') DESC, at DESC LIMIT 240");
  for(const x of rows){
    if(!s.current(x,t)||s.disputed(x)||x.truth==='inference'||withdrawnAncestry(s,x))continue;
    if(x.importance<.65&&x.uses<1&&x.kind!=='lesson')continue;
    if(s.one('SELECT 1 FROM edges WHERE src=? OR dst=? LIMIT 1',x.id,x.id))continue;
    out.push({ref:ref(x)});
    if(out.length>=6)break;
  }
  return out;
}

function unanchoredGoals(s,t){
  const goals=s.list("kind='goal' AND status='active' ORDER BY at DESC LIMIT 32")
    .filter(g=>s.current(g,t)&&!s.disputed(g)&&!g.extra?.stage&&!withdrawnAncestry(s,g));
  if(!goals.length)return [];
  const activePool=s.list("json_extract(data,'$.zone')='memory' AND kind IN ('experience','fact','lesson','card','knowledge') AND status IN ('active','fixed') ORDER BY at DESC LIMIT 200")
    .filter(x=>s.current(x,t)&&!withdrawnAncestry(s,x));
  const poolHashes=new Set(activePool.flatMap(x=>topicHashes(s,x.claim+' '+x.body.slice(0,160))));
  const out=[];
  for(const g of goals){
    if(s.one('SELECT 1 FROM edges WHERE src=? OR dst=? LIMIT 1',g.id,g.id))continue;
    const gHashes=topicHashes(s,g.claim+' '+g.body);
    if(gHashes.some(h=>poolHashes.has(h)))continue;
    out.push({ref:ref(g)});
    if(out.length>=4)break;
  }
  return out;
}

// 本地空闲巡检：零网络与模型调用，仅在空闲门禁满足时刷新空间结构性待核线索指针。
export function patrol(s,{at=now()}={}){
  if(!s||s.get('paused')||!budget(s).enabled)return {deferred:true};
  const report={
    at,
    rev:s.one('SELECT n FROM graph_revision')?.n??0,
    conflicts:activeConflictGroups(s,at),
    stale:expiredOrDrifted(s,at),
    isolated:isolatedMemories(s,at),
    goals:unanchoredGoals(s,at)
  };
  return s.atomic(()=>s.set('idle-patrol',report));
}

function signalLabel(kind){
  return ({correction:'对话纠正',repeat:'重复追问',supplement:'补充限定'})[kind]||'对话弱信号';
}

function buildSignalInsights(s,t,sharedPool){
  const raw=s.get('weak-signals',[]);
  if(!Array.isArray(raw)||!raw.length)return [];
  const buckets=new Map();

  for(const sig of raw){
    const validLocal=[];
    for(const r of sig.refs||[]){
      const x=s.item(r.id);
      if(!x||withdrawnAncestry(s,x)||!s.current(x,t)||!s.sameEvidence(x,r))continue;
      validLocal.push({ref:{id:x.id,version:x.version},item:x,shared:false});
    }
    const validShared=[];
    for(const r of sig.sharedRefs||[]){
      const x=sharedPool.get(r.space+'/'+r.id);
      if(!x||x.version!==r.version)continue;
      validShared.push({ref:{id:x.id,version:x.version,space:x.space},item:x,shared:true});
    }
    const hadTarget=sig.hadRefs||Boolean((sig.refs?.length||0)+(sig.sharedRefs?.length||0));
    if(hadTarget&&!validLocal.length&&!validShared.length)continue;

    const targets=[...validLocal,...validShared];
    if(targets.length){
      for(const target of targets){
        const key=target.shared?'shared:'+target.item.space+'/'+target.item.id:'local:'+target.item.id;
        if(!buckets.has(key))buckets.set(key,{target,signals:[]});
        buckets.get(key).signals.push(sig);
      }
    }else if(sig.kind==='repeat'&&(sig.miss||sig.env?.budgetZero||sig.env?.degraded||sig.env?.coreHeld)){
      const key=sig.env?.budgetZero?'env:budget':sig.env?.degraded?'env:vector':'miss:gap';
      if(!buckets.has(key))buckets.set(key,{target:null,mode:key,signals:[]});
      buckets.get(key).signals.push(sig);
    }
  }

  const out=[];
  for(const [key,bucket] of buckets){
    const signals=bucket.signals;
    const latest=Math.max(...signals.map(x=>x.at||0));
    const sessions=new Set(signals.map(x=>x.session)).size;
    const envHit=signals.some(x=>x.env?.budgetZero||x.env?.degraded||x.env?.coreHeld);

    if(!bucket.target){
      const budgetZero=signals.some(x=>x.env?.budgetZero);
      const degraded=signals.some(x=>x.env?.degraded);
      const counterexamples=[];
      if(budgetZero)counterexamples.push({code:'env_budget_zero',text:'上轮可用注入窗口为 0 字节，属于预算拦截而非检索排序失效'});
      if(degraded)counterexamples.push({code:'env_vector_degraded',text:'上轮本机向量检索超时降级，仅执行词面检索，构成策略漏召反例'});
      if(!envHit&&signals.length<2)counterexamples.push({code:'insufficient_repeats',text:'仅出现单次未命中追问，可能属于无需历史依据的全新问题'});
      const envPrimary=budgetZero||degraded;
      const hypotheses=[
        {code:'env_limit',text:'上下文窗口耗尽或语义服务降级导致本轮未注入关联记忆',primary:envPrimary},
        {code:'knowledge_gap',text:'当前空间缺少对应主题记忆，或查询表述与既有词面无交集',primary:!envPrimary}
      ];
      const restraint=envPrimary||signals.length<2;
      const title=envPrimary?'重复追问发生在窗口或语义受限轮次':'观察到连续未命中的重复追问线索';
      const reason=envPrimary
        ?`捕获 ${signals.length} 次重问弱信号；竞争解释对比「环境受限」与「知识缺口」，但反例显示${counterexamples.map(c=>c.text).join('；')}，排除策略退化归因。`
        :`捕获 ${signals.length} 次未命中重问弱信号（涉及 ${sessions} 个会话）；竞争解释为「空间缺少该主题记录」或「同义词面未覆盖」${counterexamples.length?'，反例：'+counterexamples[0].text:'，当前无环境故障反例'}。`;
      const next=envPrimary
        ?'在设置核对模型上下文窗口、预留与 BGE-M3 状态，禁止记为检索策略失败'
        :(restraint?'证据尚不足以发动策略调整，仅留作待核线索继续观察':'建议在记忆库检索核实该主题，按需补充事实或导入资料');
      out.push({
        id:'insight-'+hash([s.id,key,latest]).slice(0,16),
        kind:'signal',
        source:'host-signal',
        signalKind:'repeat',
        status:restraint?'hold':'review',
        title,
        reason,
        next,
        at:latest,
        count:signals.length,
        refs:[],
        hypotheses,
        counterexamples,
        restraint
      });
      continue;
    }

    const {item:x,shared:isShared}=bucket.target;
    const label=safeTitle(x.claim);
    const kinds=[...new Set(signals.map(v=>signalLabel(v.kind)))].join('/');
    const counterexamples=[];

    if(envHit){
      counterexamples.push({code:'env_throttle',text:'关联轮次存在窗口余量不足、向量降级或身份暂缓，环境干扰构成归因反例'});
    }
    if(!isShared){
      const pos=s.one('SELECT count(*) n FROM feedback WHERE object=? AND version=? AND signal>0',x.id,x.version)?.n||0;
      if(pos>0)counterexamples.push({code:'positive_feedback',text:`该版本已有 ${pos} 次明确正向反馈反例，证明其在原适用场景有效`});
      if(x.status==='fixed'||x.source==='reviewer'||(x.confidence>=.85&&x.evidence?.length>0)){
        counterexamples.push({code:'verified_anchor',text:'该记录具备人工核准、保护标记或高可信原文凭据，反驳仅凭弱信号自动降权'});
      }
    }else{
      counterexamples.push({code:'readonly_shared',text:`记录来自只读授权空间「${x.space}」，本空间禁止反向写回或调权`});
    }
    if(signals.length<2&&sessions<2){
      counterexamples.push({code:'single_signal',text:'目前仅为单次隐式弱信号，缺少跨轮次或跨会话复现'});
    }

    const hasCorrection=signals.some(v=>v.kind==='correction');
    const primaryCode=envHit?'env_or_shift':(counterexamples.some(c=>c.code==='positive_feedback'||c.code==='verified_anchor')?'scope_boundary':(hasCorrection?'fact_outdated':'scope_boundary'));
    const hypotheses=[
      {code:'fact_outdated',text:`「${label}」内容可能已随最新情况变更，或存在同题新旧版本并存`,primary:primaryCode==='fact_outdated'},
      {code:'scope_boundary',text:`「${label}」本身仍成立，但适用范围较窄，在宽泛提问下被连带召回`,primary:primaryCode==='scope_boundary'},
      {code:'env_or_shift',text:'用户仅在当前对话切换子话题、补充临时约束或受环境降级影响',primary:primaryCode==='env_or_shift'}
    ];
    const restraint=counterexamples.length>0;
    const reason=`围绕${isShared?'跨空间只读记录':'记忆'}「${label}」捕获 ${signals.length} 次${kinds}弱信号。竞争解释涵盖事实变更、适用边界偏差与临时换题；`+
      (counterexamples.length?`反例核查发现：${counterexamples.map(c=>c.text).join('；')}。`:'反例核查未发现环境受限或正向反馈冲突。');
    const next=isShared
      ?'仅作本空间待核提示；如需修订请前往源空间核实，或检查单向注入授权范围'
      :(envHit?'先排除窗口与本机向量限制，不将该弱信号计入排序退化'
      :(restraint?'存在反例或样本不足，主动保持现行权重不自动修改，待人工按需复查原文'
      :`多轮弱信号一致且无反例阻断，建议人工复核「${label}」是否需要更新版本或收紧适用说明`));

    out.push({
      id:'insight-'+hash([s.id,key,x.version]).slice(0,16),
      kind:'signal',
      source:'host-signal',
      signalKind:signals.at(-1).kind,
      status:restraint?'hold':'review',
      title:`围绕「${label}」出现${kinds}待核线索`,
      reason,
      next,
      at:latest,
      count:signals.length,
      refs:[isShared?{id:x.id,version:x.version,space:x.space}:{id:x.id,version:x.version}],
      hypotheses,
      counterexamples,
      restraint
    });
  }
  return out;
}

function buildPatrolInsights(s,t){
  const report=s.get('idle-patrol');
  if(!report||typeof report!=='object')return [];
  const stamp=Number.isInteger(report.at)?report.at:t;
  const out=[];

  for(const group of report.conflicts||[]){
    const live=(group.refs||[]).map(r=>{const x=s.item(r.id);return x&&s.sameEvidence(x,r)?x:null})
      .filter(x=>x&&!withdrawnAncestry(s,x)&&!['archived','superseded'].includes(x.status));
    if(!live.length)continue;
    const explicit=live.some(x=>x.conflict||x.truth==='disputed');
    const activePeers=live.filter(x=>s.current(x,t));
    const distinctBodies=new Set(activePeers.map(x=>normalize(x.body))).size;
    if(!explicit&&distinctBodies<2)continue;

    const head=live[0],label=safeTitle(head.claim);
    const counterexamples=[];
    if(live.length>=2){
      const times=live.map(x=>x.at).sort((a,b)=>a-b);
      if(times.at(-1)-times[0]>=86400){
        counterexamples.push({code:'temporal_gap',text:'记录写入时间跨度超过 24 小时，可能是先后状态更替而非同一时刻真矛盾'});
      }
      if(live.some(x=>x.source==='reviewer'||x.source==='operator')&&live.some(x=>x.source==='agent'||x.truth==='inference')){
        counterexamples.push({code:'authority_gap',text:'其中一方为会话推断/未核提议，另一方为人工录入或核准记录，可信度并不对等'});
      }
    }
    const temporalPrimary=counterexamples.some(c=>c.code==='temporal_gap');
    const hypotheses=[
      {code:'temporal_evolution',text:`「${label}」经历了阶段性演进，旧记录缺少有效截止时间（until）`,primary:temporalPrimary},
      {code:'true_contradiction',text:`「${label}」在同一有效范围内存在互斥主张，需核对原始出处裁决`,primary:!temporalPrimary}
    ];
    out.push({
      id:'insight-conflict-'+hash([s.id,group.key||head.id]).slice(0,14),
      kind:'conflict',
      source:'idle-patrol',
      status:'review',
      title:`空闲巡检发现「${label}」存在冲突或待裁决记录`,
      reason:`同主题下检出 ${live.length} 条未消解记录。竞争解释区分「阶段更替未封口」与「同期事实互斥」；`+
        (counterexamples.length?`反例线索：${counterexamples.map(c=>c.text).join('；')}。`:'记录处于相近时段且来源等级接近，无法自动判定先后取代。'),
      next:'事实与冲突裁决须由人工确认：请在记忆库对照依据版本，归档旧记录或保留现行版本',
      at:stamp,
      count:live.length,
      refs:live.slice(0,4).map(x=>ref(x)),
      hypotheses,
      counterexamples,
      restraint:true
    });
  }

  for(const entry of report.stale||[]){
    const x=s.item(entry.ref?.id);
    if(!x||!s.sameEvidence(x,entry.ref)||!['active','fixed'].includes(x.status)||withdrawnAncestry(s,x))continue;
    const end=x.until??x.extra?.scope?.end??null;
    const expired=end!==null&&end<=t;
    const drifted=x.kind==='card'&&x.evidence.length>0&&!s.current(x,t)&&
      x.evidence.some(r=>{const p=s.item(r.id);return p&&!withdrawnAncestry(s,p)});
    if(!expired&&!drifted)continue;

    const label=safeTitle(x.claim);
    const counterexamples=[];
    if(x.kind==='card'){
      const validRefs=x.evidence.filter(r=>{const p=s.item(r.id);return p&&s.sameEvidence(p,r)&&s.current(p,t)&&!withdrawnAncestry(s,p)}).length;
      if(validRefs>0)counterexamples.push({code:'surviving_evidence',text:`仍有 ${validRefs}/${x.evidence.length} 条底层依据保持现行有效，并非整张主题卡全部失效`});
    }
    const pos=s.one('SELECT count(*) n FROM feedback WHERE object=? AND version=? AND signal>0',x.id,x.version)?.n||0;
    if(pos>0)counterexamples.push({code:'positive_history',text:`历史上有 ${pos} 次有效使用记录，可能属于周期性延续事项`});

    const hypotheses=[
      {code:'expired_or_drifted',text:drifted?`主题卡「${label}」的部分支撑依据已修订或归档，旧摘要需重验`:`「${label}」已过设定有效期限，不宜继续自动注入`,primary:true},
      {code:'still_applicable',text:`「${label}」在现实中可能继续成立，仅尚未补充新一期核实记录`,primary:false}
    ];
    out.push({
      id:'insight-stale-'+hash([s.id,x.id,x.version]).slice(0,14),
      kind:'stale',
      source:'idle-patrol',
      status:'review',
      title:drifted?`主题卡「${label}」的支撑依据已发生演变`:`记录「${label}」已到有效期边界`,
      reason:(drifted?'空闲巡检核对证据链发现部分源记录已更新；':'空闲巡检发现该记录已超过设定截止时间；')+
        '竞争解释为「结论已过期失效」或「事实仍延续但缺续期核实」。'+
        (counterexamples.length?`反例核查：${counterexamples.map(c=>c.text).join('；')}。`:'当前无存活续期凭据。'),
      next:drifted?'建议基于现行有效依据重新提炼该主题卡，避免混入旧版摘录':'建议在记忆库核实现状，延长有效期或归档为历史记录',
      at:stamp,
      count:1,
      refs:[ref(x)],
      hypotheses,
      counterexamples,
      restraint:true
    });
  }

  for(const entry of report.isolated||[]){
    const x=s.item(entry.ref?.id);
    if(!x||!s.sameEvidence(x,entry.ref)||!s.current(x,t)||s.disputed(x)||x.truth==='inference'||withdrawnAncestry(s,x))continue;
    if(s.one('SELECT 1 FROM edges WHERE src=? OR dst=? LIMIT 1',x.id,x.id))continue;

    const label=safeTitle(x.claim);
    const rejected=s.one("SELECT count(*) n FROM suggestions WHERE (src=? OR dst=?) AND state='withdrawn'",x.id,x.id)?.n||0;
    const counterexamples=rejected>0
      ?[{code:'rejected_links',text:`人工此前已忽略或撤销 ${rejected} 条候选关联，证明该记忆应保持独立`}]
      :[];
    const hypotheses=[
      {code:'missing_link',text:`「${label}」与空间内既有主题存在潜在关联，但尚未建立证据连接`,primary:!rejected},
      {code:'standalone_domain',text:`「${label}」属于独立新事项，强行并入旧主题会造成交叉干扰`,primary:rejected>0}
    ];
    out.push({
      id:'insight-isolated-'+hash([s.id,x.id]).slice(0,14),
      kind:'isolated',
      source:'idle-patrol',
      status:rejected>0?'hold':'review',
      title:`高价值记忆「${label}」尚无关联网络`,
      reason:`空闲巡检发现该记录重要度或复用较高但无关联边。竞争解释为「缺少桥接线索」或「天然独立主题」；`+
        (counterexamples.length?`反例：${counterexamples[0].text}。`:'尚未检索到人工驳回关联的反例。'),
      next:rejected>0?'尊重人工驳回反例，保持独立节点不再重复建议挂接':'可在星图或记忆详情查找相关记录，确认有共同依据后再连接',
      at:stamp,
      count:1,
      refs:[ref(x)],
      hypotheses,
      counterexamples,
      restraint:rejected>0
    });
  }

  for(const entry of report.goals||[]){
    const g=s.item(entry.ref?.id);
    if(!g||!s.sameEvidence(g,entry.ref)||g.kind!=='goal'||!s.current(g,t)||s.disputed(g)||g.extra?.stage||withdrawnAncestry(s,g))continue;
    if(s.one('SELECT 1 FROM edges WHERE src=? OR dst=? LIMIT 1',g.id,g.id))continue;

    const label=safeTitle(g.claim);
    const collectOff=!s.get('collect',true);
    const goalOff=s.get('attention',{})?.goals===false;
    const counterexamples=[];
    if(collectOff)counterexamples.push({code:'collect_disabled',text:'当前空间已关闭自动采集，近期对话进展不会自动沉淀为关联依据'});
    if(goalOff)counterexamples.push({code:'goal_attention_off',text:'大脑设置已关闭长期目标参考，该目标当前处于人工静默状态'});
    const cfgPrimary=counterexamples.length>0;
    const hypotheses=[
      {code:'missing_episodes',text:`长期目标「${label}」尚无配套的实践经历或经验卡片支撑`,primary:!cfgPrimary},
      {code:'intentionally_muted',text:'用户已暂停目标注入或自动采集，并非目标被系统遗漏',primary:cfgPrimary}
    ];
    out.push({
      id:'insight-goal-'+hash([s.id,g.id]).slice(0,14),
      kind:'goal',
      source:'idle-patrol',
      status:cfgPrimary?'hold':'review',
      title:`长期目标「${label}」暂缺关联进展依据`,
      reason:`空闲巡检未发现与该目标直接相连的活跃经历或主题卡。竞争解释为「缺少已记录进展」或「采集/目标开关静默」；`+
        (counterexamples.length?`反例核查：${counterexamples.map(c=>c.text).join('；')}。`:'当前采集与目标参考均开启，确属依据空白。'),
      next:cfgPrimary?'保持当前开关配置，不自动生成打扰提示':'后续在相关任务积累可核实经历后再建立关联或提炼主题卡',
      at:stamp,
      count:1,
      refs:[ref(g)],
      hypotheses,
      counterexamples,
      restraint:true
    });
  }
  return out;
}

// 纯只读导出：动态复核当前有效性与授权，输出包含竞争解释与反例的待核洞察数组。
export function insights(s,{limit=12}={}){
  if(!s)return freeze([]);
  const t=now(),cap=Math.max(1,Math.min(50,Number(limit)||12));
  const sharedPool=activeSharedMap(s);
  const all=[
    ...buildSignalInsights(s,t,sharedPool),
    ...buildPatrolInsights(s,t)
  ];
  all.sort((a,b)=>b.at-a.at||Number(a.restraint)-Number(b.restraint)||a.id.localeCompare(b.id));
  return freeze(all.slice(0,cap));
}
