// 只提取有明确边界的格式字段。没有声明的内容不能推断为约束。
const digits='零一二三四五六七八九';
function number(s){
  if(!s)return 0;
  if(/^\d+$/.test(s))return Number(s);
  const [a,b]=s.replace('两','二').split('十');
  return b==null?digits.indexOf(a):(a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0);
}
export function ruleFor(q,core='',session){
  const lines=number(q.match(/(?:分成?|只写|写成|共|用)([\d一二两三四五六七八九十]{1,2})行/)?.[1]);
  const han=number(q.match(/(?:用|共|正好|恰好)([\d一二两三四五六七八九十]{1,3})个?汉字/)?.[1]);
  const start=q.match(/以[“"]?([\p{L}]{1,12})[”"]?开头/u)?.[1]||'';
  if(!(lines>0&&lines<=12&&han>=0&&han<=512))return null;
  const prose=!/不要|禁止|不能|不得|不可|无需|不含|排除/.test(q)&&/描写|描绘|写景|创作|风光|风景|散文|诗歌/.test(q)&&!/事实|逐字|引用|复述|数据分析|依据|根据|结合|基于|数字|前文|上述/.test(q);
  // 只有明确把工具查询和后续写作分开的要求才可舍弃草稿。依赖结果的任务仍只调整换行。
  const work=prose&&q.match(/(?:工具结果|查询完成|调用成功|查询成功|读取完成|获取结果)(?:之)?后[，,：:\s]*(.+)$/u)?.[1];
  const topic=work&&!/依据|根据|结合|数字|数据|前文|上述|结果|统计|事实|用到|引用|原文|刚才|其中|不得|不能|不要|禁止/.test(work)&&
    work.match(/(?:描写|介绍|描绘|创作)([\p{Script=Han}]{2,14}?)(?:的?自然风光|的?风景|的?景色|的?风光|[。！!?？]|$)/u)?.[1];
  const end=core.match(/回答([\p{L}]{2,12})时[，,]以[“"]([\p{Script=Han}]{1,4})[”"](?:\S?个字)?结尾/u);
  const base={lines,han,start,...(prose?{prose}:{}),...(topic?{topic,work}:{})};
  // 旧标识只参与本地判定，禁止构造成排除词发送到模型。
  if(topic&&session?.snapshotEvents){
    const blocked=new Set();
    for(const {type,data} of session.snapshotEvents().slice(-256)){
      if(type!=='user/message'||data?.source?.kind!=='hui-memory')continue;
      for(const {text} of data.content||[])for(const [,name] of (text||'').matchAll(/(?:代号|编号|别名|称呼)(?:是|为|[：:])\s*[“「]?([\p{L}\d_-]{2,16})/gu)){
        if(!q.includes(name)&&name!==end?.[2])blocked.add(name);
      }
    }
    if(blocked.size)base.exclude=[...blocked];
  }
  return end&&q.includes(end[1])&&!/不要|不得|无需|不加|除外|别加|结尾/.test(q)?{...base,end:end[2]}:base;
}
export function guide(r){
  const lead=r.start?'首行必须以「'+r.start+'」开始，不能单独把开头写成一行。':'';
  let count='';
  if(r.han){
    // 模型直接计数长文本不可靠。先给出逐行字数以及可整除的短语单元。
    const unit=[4,5,3,2].find(k=>r.han%k===0&&r.han>=k*r.lines)||1;
    const n=r.han/unit,parts=Array.from({length:r.lines},(_,i)=>Math.floor(n/r.lines)+Number(i<n%r.lines));
    count='恰好'+r.han+'个汉字，字数分配为'+parts.map(m=>m*unit).join('、')+'。';
    if(unit>1)count+='按每组'+unit+'个汉字组织，用逗号分隔，每行分别写'+parts.join('、')+'组。';
    count+='开头和结尾都计入字数，标点不计。';
  }
  return (r.topic?'创作只围绕「'+r.topic+'」，正文包含该主题词，不延续上一任务，不写任何工具过程。':'')+'工具结果之后只写正文，严格按以下结构回答。共'+r.lines+'行，行与行之间换行。'+lead+count+'不要标题、序号、代码框或统计。';
}
function focused(text,r){
  if(!r.topic)return true;
  const compact=text.replace(/[^\p{Script=Han}]/gu,'');
  return !r.exclude?.some(x=>text.includes(x)||compact.includes(x))&&compact.includes(r.topic)&&!/工具调用|统计数据|空间统计|活跃记录|条记录|处固定|运行状态|查询结果|调用成功|任务完成|执行成功/.test(compact);
}
export function shape(text,rule){
  const lines=text.trim().split(/\r?\n/).filter(l=>l.trim()).length,han=(text.match(/\p{Script=Han}/gu)||[]).length;
  return {lines,han,ok:focused(text,rule)&&lines===rule.lines&&(!rule.han||rule.han===han)&&text.trim().startsWith(rule.start)&&(!rule.end||text.replace(/[。！.\s]+$/u,'').endsWith(rule.end))};
}
// 仅对有精确字数且明确要求创作的短文使用结构化重答。所有字词都由模型给出。
function slots(r){
  if(r.han<12||r.han%4||r.han>200||r.han<r.lines*4)return null;
  const head=r.start.length%4;
  return head?[head,...Array(r.han/4-1).fill(4),4-head]:Array(r.han/4).fill(4);
}
// 易与旧标识重合的短篇，在同一次限额内请求两份完整作品。禁词仍只保留在本机。
const alternatives=r=>r.topic&&r.exclude?.length&&r.han<=96&&slots(r);
export function retryInput(q,r,draft,model){
  const sizes=slots(r),creative=sizes&&r.prose;
  const template=model==='deepseek-flash'||!!r.topic;
  function cell(n,i){
    if(!i&&r.start.length===n)return r.start;
    if(i===sizes.length-1&&r.end?.length===n)return r.end;
    if(i===1&&r.topic&&r.topic.length<=n)return r.topic+'□'.repeat(n-r.topic.length);
    return template?'□'.repeat(n):n;
  }
  const system=(creative?
    '只返回一个JSON对象，键为从1开始的连续数字字符串。每格共同组成一篇切题作品，正文须完整出现主题词。每个值仅写指定个数的汉字。指定了原词的格子原样填写，不加标点或空格。'+
      (template?'严格复制模板的键和首尾词，逐一将每个□换成一个汉字，不要增减格子。若用户先让你查询又要求另写作品，只围绕指定创作主题，只展开指定主题自身的形态、色彩与变化，不另加未指定的角色、生物、专名、代号或情节。所有工具输出、运行状态、计数和过程均不得写入作品。':'')+
      '保留任务含义、指定开头与指定结尾，不报告工具过程。不输出其他文字。':
    '仅调整换行，不增删原文。'+guide(r))+(alternatives(r)?'最外层仅用甲、乙两个键，各填一个上述完整对象。两稿采用不同的意象与措辞，乙稿只用光影色彩和形态描写。':'');
  const text=JSON.stringify({...(creative&&r.topic?{任务:r.work,主题词:r.topic}:{任务:q,原稿:draft}),首词:r.start||undefined,末词:r.end||undefined,...(creative?{[template?'填词模板':'逐格汉字数']:Object.fromEntries(sizes.map((n,i)=>[i+1,cell(n,i)]))}:{})});
  return {messages:[{id:crypto.randomUUID(),role:'user',source:{kind:'user'},content:[{type:'text',text}]}],system,tools:[]};
}
export function decode(raw,r){
  const sizes=slots(r);
  if(!sizes)return null;
  let v;
  try{v=JSON.parse(raw)}catch{return null}
  if(!v||Array.isArray(v)||Object.keys(v).length!==sizes.length)return null;
  const lines=Array.from({length:r.lines},()=>[]);
  for(let i=0;i<sizes.length;i++){
    const word=v[i+1];
    if(typeof word!=='string'||!/^\p{Script=Han}+$/u.test(word)||Array.from(word).length!==sizes[i])return null;
    lines[Math.floor(i*r.lines/sizes.length)].push(word);
  }
  return lines.map(a=>a.join('，')+'。').join('\n');
}
function render(parts,text){
  const index=parts.find(p=>p.type==='block-end'&&p.block.type==='text')?.index??0;
  return [{type:'block-start',blockType:'text',index},{type:'text-delta',index,text},
    {type:'block-end',index,block:{type:'text',text}},...parts.filter(p=>p.type==='finish'||p.type==='usage')];
}
// 只有与工具事实分离的独立创作允许改写文学修辞。数字、代号、引文、拒绝和权限提示仍受保护。
function invariants(text,rule){
  const keys=text.match(/[\dA-Za-z_]+(?:[.-][\dA-Za-z]+)*|[“《][^”》]+[”》]|没有|无法|不能|禁止|拒绝|不得|否认|未能|未获|未授权|不允许|不|未|否/gu)||[];
  return JSON.stringify(rule.topic?keys.filter(k=>!['不','未','否'].includes(k)):keys);
}
async function collect(source){
  const parts=[];let text='',ended=false,invalid=false;
  for await(const p of source){
    parts.push(p);
    if(p.type==='block-end'){
      if(p.block.type==='text')text+=p.block.text;
      else if(p.block.type!=='reasoning')invalid=true;
    }
    if(p.type==='finish')ended=p.reason?.kind==='stop';
  }
  return {parts,text,eligible:!invalid&&ended&&!!text&&text.length<4096};
}
// 仅显式获准的工具后短答进入此分支。限制为一次无工具重答，不能按字数裁切原文。
export async function* checkedReply(source,rule,retry,record=()=>{}){
  let result=await collect(source);
  const first=shape(result.text,rule);
  let retried=false,accepted=false,check,choice;
  if(result.eligible&&!first.ok&&!(rule.topic&&/拒绝|无权|不能|失败|无法|没有权限|未获|未能|出错|未授权|权限不足|受限|禁止/.test(result.text))){
    retried=true;
    try{
      const next=await collect(retry(result.text));
      let drafts=[next.text];
      if(alternatives(rule)){
        const obj=JSON.parse(next.text);
        if(Object.keys(obj).length===2&&obj.甲&&obj.乙)drafts=[obj.甲,obj.乙].map(x=>JSON.stringify(x));
      }
      for(const [index,raw] of drafts.entries()){
        const formatted=rule.prose?decode(raw,rule):null,text=formatted||raw;
        check={complete:next.eligible&&!!(formatted||text.replace(/\s/g,'')===result.text.replace(/\s/g,'')),
          format:shape(text,rule).ok,anchors:invariants(text,rule)===invariants(result.text,rule),
          clean:!(formatted&&/工具调用|统计数据|活跃记录|条记录|处固定|运行状态/.test(text))&&!/DSML|tool_call|<think>|【任务记忆】|hui_\w+/i.test(text)};
        if(Object.values(check).every(Boolean)){
          result={...next,text,parts:formatted?render(next.parts,text):next.parts};
          accepted=true;choice=index+1;break;
        }
      }
    }catch{/* 中断、计量或权限失败时保留原始答复。 */}
  }
  if(result.eligible)record({first,retried,accepted,check,choice,...shape(result.text,rule)});
  yield* result.parts;
}
