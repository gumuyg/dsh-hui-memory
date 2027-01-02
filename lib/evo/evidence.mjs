import {requireOk,ref} from './db.mjs';
import {scopeOf,normalize,requestOnly,unsuitable,restricted} from './meaning.mjs';

// 从原文资料提炼待核候选：只生成待核记忆，保留原句、上下文、时态与说话人。
// 说话人未记录时保持“未标注”，不按内容猜测；只有片段原文时明确标出“只有相关原文”。
export const CANDIDATE_KINDS=['fact','preference','lesson','experience','hypothesis'];
const TENSE_LABEL={past:'过去',present:'现在',future:'将来',unspecified:'未标明'};
const SPEAKER_LABEL={user:'用户',assistant:'助手（会话回答）',system:'系统',unknown:'未标注说话人'};
const speakerLabel=v=>SPEAKER_LABEL[v]||v;

function resolve(s,x){
  let quote='',context='',doc=null,locator='',scope=null;
  if(x.kind==='knowledge'){
    const passage=s.item(x.source);
    doc=passage?s.item(passage.source):null;
    quote=x.body;
    context=passage?.body||x.body;
    locator=x.evidence?.[0]?.locator||'';
    scope=x.extra?.scope||null;
  }else if(x.kind==='passage'){
    doc=s.item(x.source);
    quote=x.body;
    const headings=Array.isArray(x.extra?.headings)?x.extra.headings.filter(Boolean).slice(-4):[];
    context=[doc?.claim,...headings].filter(Boolean).join(' · ')||'原文片段';
    locator=x.evidence?.[0]?.locator||'';
    scope=scopeOf(doc?.claim||x.claim, x.body).scope;
  }else{
    requireOk(false,'仅可从提炼知识或原文片段中提炼候选');
  }
  requireOk(!x.extra?.unsafe&&x.extra?.format!=='code','该片段涉及推演、代码或不可引用内容，不能提炼候选');
  requireOk(x.truth!=='inference','推断内容不能直接提炼为候选');
  const title=doc?.claim||x.claim||'资料';
  const tense=scope?.tense||scopeOf(title,quote).scope.tense||'unspecified';
  const rawSpeaker=x.extra?.speaker??doc?.extra?.speaker;
  const knownSpeaker=typeof rawSpeaker==='string'&&rawSpeaker.trim()?rawSpeaker.trim().slice(0,40):null;
  const assistant=typeof doc?.source==='string'&&/^reply-/.test(doc.source);
  const speaker=knownSpeaker?{value:knownSpeaker,label:speakerLabel(knownSpeaker),known:true}
    :doc?.zone==='internal'&&/^turn-/.test(doc.source)?{value:'user',label:SPEAKER_LABEL.user,known:true}
    :assistant?{value:'assistant',label:speakerLabel('assistant'),known:true}
    :{value:'unknown',label:speakerLabel('unknown'),known:false};
  const onlyRaw=x.kind==='passage';
  const suggested=onlyRaw
    ?{claim:title.slice(0,120),body:x.body.slice(0,800)}
    :{claim:(x.claim||title).slice(0,120),body:x.body};
  return {quote,context,doc,locator,scope,tense,title,speaker,onlyRaw,suggested};
}

export function evidencePreview(s,{id,version}={}){
  requireOk(typeof id==='string'&&id&&Number.isSafeInteger(version)&&version>0,'缺少证据对象或版本');
  const x=s.item(id);
  requireOk(x&&x.version===version,'证据不存在或版本已变化，请刷新');
  requireOk(['knowledge','passage'].includes(x.kind),'仅可从提炼知识或原文片段中提炼候选');
  requireOk(x.zone!=='memory'&&s.current(x)&&!x.conflict&&x.truth!=='disputed','证据已失效、冲突或不属于原文资料');
  const r=resolve(s,x);
  return {id,version:x.version,kind:x.kind,title:r.title,quote:r.quote,context:r.context,
    speaker:r.speaker,tense:r.tense,tenseLabel:TENSE_LABEL[r.tense]||r.tense,
    scope:r.scope||null,locator:r.locator,at:x.at,onlyRaw:r.onlyRaw,
    note:r.onlyRaw
      ?'只有相关原文：这条证据尚未形成可确认结论；候选保留原句与上下文，需你补全表述并人工核对。'
      :'来自已提炼的知识句；仍只生成待核候选，保留原句、上下文、时态与说话人，确认后才生效。',
    suggested:r.suggested};
}

export function createEvidenceCandidate(s,input={},actor='workbench'){
  return candidate(s,input,actor,false);
}
function candidate(s,{id,version,claim,body,kind='fact',speaker},actor,active,attributes={}){
  return s.atomic(()=>{
    const ev=evidencePreview(s,{id,version});
    requireOk(CANDIDATE_KINDS.includes(kind),'候选类型仅限本地记忆单元');
    requireOk(typeof claim==='string'&&claim.trim()&&claim.trim().length<=240,'请填写候选主张');
    requireOk(typeof body==='string'&&body.trim()&&body.trim().length<=8000,'请填写候选正文');
    const claimText=claim.trim(),bodyText=body.trim();
    const source=s.item(id);
    const override=typeof speaker==='string'&&speaker.trim()?speaker.trim().slice(0,40):null;
    const prior=s.list("json_extract(data,'$.zone')='memory' AND json_extract(data,'$.extra.fromEvidence.id')=?",source.id)
      .find(x=>x.status==='pending'&&x.claim===claimText&&x.body===bodyText&&x.extra?.fromEvidence?.version===source.version);
    if(prior)return {item:prior,duplicate:true,preview:ev};
    const scope={...(ev.scope||{}),tense:ev.tense};
    const extra={dated:false,scope,...attributes,
      fromEvidence:{id:source.id,version:source.version,kind:source.kind,title:ev.title,quote:ev.quote,
        context:ev.context,speaker:override||ev.speaker.value,speakerKnown:!!override||ev.speaker.known,
        speakerLabel:override?speakerLabel(override):ev.speaker.label,tense:ev.tense,locator:ev.locator,
        at:ev.at,onlyRaw:ev.onlyRaw}};
    const item=s.add({kind,claim:claimText,body:bodyText,zone:'memory',status:active?'active':'pending',truth:'reported',
      source:active?'auto-fact':actor==='organize'?'auto-candidate':'reviewer',
      confidence:active?source.confidence:.5,evidence:[ref(source)],extra},active?'auto-fact':'evidence-candidate');
    s.link(item.id,source.id,'依据',1,[ref(source)]);
    s.event('memory',active?'auto-fact':'candidate-created',item,{from:source.id,onlyRaw:ev.onlyRaw,tense:ev.tense,speaker:extra.fromEvidence.speaker,actor});
    return {item,duplicate:false,preview:ev};
  });
}

// 原文及知识句仍各自保留。只有真实用户的完整单句、白名单物件和属性才可免审。
const objectFact=/^(?:我的|这个|这只|这本|这把|这张)?(?:背包|书包|水杯|杯子|笔记本|钢笔|桌子|书桌|椅子|键盘|鼠标|手机壳|行李箱|雨伞|封面|图标|按钮|画布|背景)(?:的?(?:颜色|底色|主色|材质|形状))?$/u;
const attribute=/^(?:(?:深|浅|亮|暗|天|海|藏|墨|米|银)?[红橙黄绿青蓝紫黑白灰粉棕金银]色|圆形|方形|长方形|正方形|三角形|椭圆形|木质|木制|塑料|陶瓷|不锈钢|玻璃|棉质|皮革)(?:的)?$/u;
export function organize(s,doc,userTurn=false){
  if(s.library.setting('sources:'+s.id,[]).length||s.get('paused')||
    doc.zone==='internal'&&(!userTurn||!/^turn-/.test(doc.source))||
    restricted.test((doc.claim+doc.body).normalize('NFKC'))||unsuitable(doc,doc.at))return;
  const rows=s.rows("SELECT k.id FROM items k JOIN items p ON p.id=json_extract(k.data,'$.source') "+
    "WHERE k.kind='knowledge' AND k.status='active' AND json_extract(p.data,'$.source')=? ORDER BY k.rowid LIMIT 24",doc.id);
  let added=0;
  for(const {id} of rows){
    const x=s.item(id),p=s.item(x.source);
    if(!x.extra.rule||x.truth!=='reported'||unsuitable(x,x.at)||
      p.extra.format!=='paragraph'||requestOnly(p.body)||p.body.trim()!==x.body.trim())continue;
    const m=x.body.trim().match(/^([\p{Script=Han}]{2,18})(?:是|为|：)([\p{Script=Han}]{2,18})。?$/u);
    if(!m||m[1]!==x.claim)continue;
    const value=m[2].replace(/的$/u,'');
    const type=value.endsWith('色')?'颜色':value.endsWith('形')?'形状':'材质';
    const object=x.claim.replace(/的?(?:颜色|底色|主色|形状|材质)$/u,'');
    const aliases=[object,object+type,object+'的'+type];
    if(type==='颜色')aliases.push(object+'底色',object+'的底色',object+'主色',object+'的主色');
    const safe=objectFact.test(x.claim)&&attribute.test(m[2])&&aliases.includes(x.claim);
    if(!safe&&!/(?:名称|代号|别名|开馆日|闭馆日|开放日|颜色|材质|形状|主题色)$/u.test(x.claim))continue;
    const keys=safe?aliases:[x.claim];
    const peers=s.list("kind<>'entity' AND json_extract(data,'$.zone')='memory' AND json_extract(data,'$.claim') IN (SELECT value FROM json_each(?))",JSON.stringify(keys));
    const prior=peers.filter(y=>y.source==='auto-fact'&&y.extra.attribute===type);
    const direct=userTurn&&doc.zone==='internal'&&safe&&doc.body.trim()===x.body.trim();
    const active=direct&&!peers.length;
    if(direct){
      for(const y of prior)if(y.extra.value!==value&&s.current(y)){
        s.update(y.id,y.version,{status:'pending'},'auto-recheck');
        s.log('auto-recheck',y.id,{version:y.version,evidence:id});
      }
    }
    if(!s.current(x)||s.disputed(x))continue;
    if(prior.some(y=>y.extra.value===value)||peers.some(y=>normalize(y.body).replace(/。$/u,'')===normalize(x.body).replace(/。$/u,'')||y.status==='pending'||y.conflict))continue;
    const {item}=candidate(s,{id:x.id,version:x.version,claim:x.claim,body:x.body},'organize',active,active?{attribute:type,value}:{});
    for(const y of prior)s.link(item.id,y.id,'待核',.55,[ref(item),ref(s.item(y.id))]);
    if(++added===3)break;
  }
}
