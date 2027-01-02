const selectBox=(name,label,items,selected)=>`<label>${h(label)}<select name="${name}">${items.map(([id,name])=>opt(id,name,selected)).join('')}</select></label>`;
const hiddenValue=(name,value)=>`<input type="hidden" name="${name}" value="${h(value)}">`;
const phase={queued:'已排队',waiting:'等待证据',testing:'沙箱对照中',shadow:'影子试跑',limited:'有限试用',graduated:'长期保留',expired:'观察期满',stopped:'已停用',rolled:'已回滚',failed:'未通过',blocked:'已拦截'};
const word={...labels,...phase,...kinds,...STATUS_TEXT,reported:'转述记录',disputed:'有争议',firsthand:'亲历',inference:'推断',memory:'本地记忆',internal:'内部资料',external:'外部资料','auto-fact':'自动整理','auto-candidate':'自动提炼待核',operator:'手动录入',agent:'会话提议',reviewer:'人工审核',replay:'回放',reflection:'反思',recall:'检索',injection:'注入',brain:'大脑',docs:'资料',config:'设置',execute:'执行方案',controls:'权限调整',undo:'撤回',diagnose:'分析事件',propose:'生成建议',restore:'恢复备份',discover:'发现问题',reindex:'重建索引',share:'分享方法',withdraw:'撤回授权',outcome:'任务评价',model:'模型配置','undo-replay':'撤销回放','growth-config':'调整成长预算','growth-cost':'预留试验资源',light:'轻量',standard:'标准',deep:'深度',past:'过去',future:'将来',present:'当前',source:'来源',feedback:'任务评价'};
const translate=(k,other='其他操作')=>Object.hasOwn(word,k)?word[k]:/[\u4e00-\u9fff]/.test(k)?k:other;
const technical=v=>/(?:```|(?:^|\s)(?:export |import .+ from |function\s+\w+\s*\(|(?:const|let|var)\s+[^=]+=|(?:node|npm|git|npx|powershell|cmd|python)\s+|[A-Za-z]:[\\/])|<\/?[a-z][\w-]*[ >]|[{,]\s*["'][^"']+["']\s*:|=>\s*[{(]|<\|?tool_|^#!|(?:SELECT|INSERT|UPDATE)\s+\S+\s+(?:FROM|INTO|SET))/im.test(String(v));
const SECRET_MASK='[敏感信息已遮蔽]';
const secretKey='(?:(?:[a-z0-9_-]*[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|auth[_-]?token|session[_-]?token|secret[_-]?key|secret|token|password|passwd|pwd|cookie|authorization|credential))';
const secretKeyName=new RegExp('^'+secretKey+'$','i');
const secretTokenRe=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|\b(?:sk-[a-zA-Z0-9_-]{6,}|gh[pousr]_[a-zA-Z0-9]{10,}|glpat-[a-zA-Z0-9_-]{10,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[a-zA-Z0-9-]{10,}|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}(?:\.[a-zA-Z0-9_-]+)?|Bearer\s+[A-Za-z0-9._~+/=-]{6,}))/gi;
const secretAssignRe=new RegExp('(?:^|[^\\w])(?:\\\\?["\'])?'+secretKey+'(?:\\\\?["\'])?\\s*[:=]\\s*','gi');
const findJsonEnd=(str,start)=>{
  const open=str[start],close=open==='{'?'}':']';
  let depth=0,inStr=false,esc=false;
  for(let i=start;i<str.length;i++){
    const ch=str[i];
    if(inStr){
      if(esc){esc=false;continue}
      if(ch==='\\'){esc=true;continue}
      if(ch==='"')inStr=false;
      continue;
    }
    if(ch==='"'){inStr=true;continue}
    if(ch===open)depth++;
    else if(ch===close){depth--;if(depth===0)return i+1}
  }
  return -1;
};
const scrubJsonValue=(node)=>{
  if(typeof node==='string'){
    const s=redact(node);
    return {value:s,changed:s!==node};
  }
  if(Array.isArray(node)){
    let changed=false;
    const out=node.map(item=>{const r=scrubJsonValue(item);if(r.changed)changed=true;return r.value});
    return {value:out,changed};
  }
  if(node&&typeof node==='object'){
    let changed=false;
    const out={};
    for(const [k,v] of Object.entries(node)){
      if(secretKeyName.test(k)){out[k]=SECRET_MASK;changed=true}
      else{const r=scrubJsonValue(v);if(r.changed)changed=true;out[k]=r.value}
    }
    return {value:out,changed};
  }
  return {value:node,changed:false};
};
const scanLooseValueEnd=(str,pos)=>{
  if(pos>=str.length)return pos;
  if(str[pos]==='\\'&&str[pos+1]==='"'){
    let i=pos+2;
    while(i<str.length){
      if(str[i]==='\\'&&str[i+1]==='"'){
        let bs=0;for(let j=i;j>=pos+2&&str[j]==='\\';j--)bs++;
        const after=str.slice(i+2);
        if(bs%2===1&&/^\s*(?:[,}\]\r\n]|$)/.test(after))return i+2;
        i+=2;continue;
      }
      if(str[i]==='\r'||str[i]==='\n')return i;
      i++;
    }
    return str.length;
  }
  if(str[pos]==='"'||str[pos]==="'"){
    const q=str[pos];let i=pos+1,esc=false;
    while(i<str.length){
      const ch=str[i];
      if(esc){esc=false;i++;continue}
      if(ch==='\\'){esc=true;i++;continue}
      if(ch===q)return i+1;
      if(ch==='\r'||ch==='\n')return i;
      i++;
    }
    return str.length;
  }
  if(str[pos]==='['||str[pos]==='{'){
    const end=findJsonEnd(str,pos);
    return end>pos?end:str.length;
  }
  let i=pos;
  while(i<str.length&&!/[\s,;}\]\r\n]/.test(str[i]))i++;
  return i;
};
const scrubLooseSecrets=(str)=>{
  let s=str.replace(secretTokenRe,SECRET_MASK);
  secretAssignRe.lastIndex=0;
  let out='',last=0,m;
  while((m=secretAssignRe.exec(s))!==null){
    const valStart=m.index+m[0].length;
    const valEnd=scanLooseValueEnd(s,valStart);
    if(valEnd<=valStart)continue;
    const valSlice=s.slice(valStart,valEnd);
    if(valSlice===SECRET_MASK||valSlice==='"'+SECRET_MASK+'"'){secretAssignRe.lastIndex=valEnd;continue}
    const lead=m[0][0]&&!/[\\"'a-zA-Z0-9_]/.test(m[0][0])?1:0;
    out+=s.slice(last,m.index+lead)+SECRET_MASK;
    last=valEnd;
    secretAssignRe.lastIndex=valEnd;
  }
  return last?out+s.slice(last):s;
};
const redact=v=>{
  const s=String(v??'');
  if(!s)return '';
  const trimmed=s.trim();
  if(trimmed&&(trimmed[0]==='{'||trimmed[0]==='['||trimmed[0]==='"')){
    try{
      const parsed=JSON.parse(trimmed);
      if(parsed&&typeof parsed==='object'){
        const r=scrubJsonValue(parsed);
        if(r.changed)return JSON.stringify(r.value);
      }else if(typeof parsed==='string'){
        const inner=redact(parsed);
        if(inner!==parsed)return JSON.stringify(inner);
      }
    }catch{}
  }
  let out='',last=0;
  for(let i=0;i<s.length;i++){
    if(s[i]==='{'||s[i]==='['){
      const end=findJsonEnd(s,i);
      if(end>i){
        try{
          const parsed=JSON.parse(s.slice(i,end));
          if(parsed&&typeof parsed==='object'){
            const r=scrubJsonValue(parsed);
            if(r.changed){out+=s.slice(last,i)+JSON.stringify(r.value);last=end;i=end-1;continue}
          }
        }catch{}
      }
    }
  }
  const mid=last?out+s.slice(last):s;
  return scrubLooseSecrets(mid);
};
const hasSecret=v=>{const s=String(v??'');return !!s&&redact(s)!==s};
const compactPath=v=>String(v).replace(/[A-Za-z]:[\\/](?:[^\s"'`<>|]*[\\/])?([^\s"'`<>|\\/:]+)/g,(_,base)=>'…/'+base);
const prose=(v,limit=180)=>{
  const raw=String(v??'').trim();
  if(!raw)return '';
  const safe=compactPath(redact(raw));
  if(!technical(raw)&&!hasSecret(raw))return safe.length>limit?safe.slice(0,limit)+'…':safe;
  const flat=safe.replace(/```[\w-]*\n?/g,'').replace(/\s+/g,' ').trim();
  return flat.length>limit?flat.slice(0,limit)+'…':flat;
};
const safeQuery=(x)=>{
  const rawClaim=String(x?.claim||'').trim();
  if(!rawClaim||hasSecret(rawClaim))return kinds[x?.kind]||'记忆';
  const claim=prose(rawClaim,48);
  if(claim&&!claim.includes(SECRET_MASK))return claim;
  return kinds[x?.kind]||'记忆';
};
const titlesZh={id:'编号',version:'版本',claim:'主张',body:'内容',source:'来源',kind:'类型',at:'记录时间',ts:'版本时间',confidence:'可信度',importance:'重要性',strength:'强度',status:'状态',before:'先前',after:'调整后',signal:'评价',result:'结果',actor:'执行方',type:'事件',reason:'原因',evidence:'证据',object:'对象',target:'目标',zone:'分区',module:'模块',locator:'原文位置',truth:'依据',current:'是否有效',src:'起点',dst:'终点',w:'权重',scope:'范围',expires:'有效至',state:'进度',space:'空间',query:'问题',summary:'摘要',done:'已完成',total:'总数',method:'方法',model:'模型',dim:'维度',count:'数量',missing:'待建',active:'已启用',details:'详情',provider:'服务',versionId:'版本号',offset:'已处理',accepted:'已接收',discarded:'未采信',byRule:'规则提取',failure:'异常',positive:'有效',negative:'误召',op:'操作',weight:'关联度',from:'来自',to:'指向',assessment:'评估',preview:'对照',position:'排名',score:'得分',usage:'使用情况',extra:'补充',tasks:'任务',rollbacks:'回退',ids:'范围',text:'说明',name:'名称',original:'原文',value:'值',why:'理由',task:'任务',note:'备注',record:'记录',memoryId:'记忆编号',memo:'备注',decision:'判断',direction:'方向'};
function describe(x,level=0){
  if(x==null||x==='')return '—';
  if(typeof x!=='object')return typeof x==='boolean'?(x?'是':'否'):h(prose(translate(x,x)));
  if(level>3)return '另有证据';
  if(Array.isArray(x))return x.slice(0,36).map(v=>'<div class="item">'+describe(v,level+1)+'</div>').join('')||'暂时没有记录';
  const fields=Object.entries(x).filter(([k])=>Object.hasOwn(titlesZh,k)||/[一-龥]/.test(k));
  return fields.length?'<dl>'+fields.map(([k,v])=>' <dt>'+h(titlesZh[k]||k)+'</dt><dd>'+(secretKeyName.test(k)?'[敏感信息已遮蔽]':['at','ts','expires','起始','截至'].includes(k)&&v?date(v):describe(v,level+1))+'</dd>').join('')+'</dl>':'已保存在本地审计记录中';
}
const percent=n=>Math.round(n*100)+'%';
const renderEvoLadder=j=>{
  const st=j.state||'queued';
  const order={queued:0,waiting:0,testing:1,shadow:2,limited:3,graduated:5,expired:4,stopped:4,rolled:4,failed:1,blocked:1};
  const cur=order[st]??0;
  const endWarn=['rolled','failed','blocked','stopped','expired'].includes(st);
  const endLabel=st==='graduated'?'长期保留':st==='rolled'?'已回滚':st==='expired'?'观察期满':st==='stopped'?'已停用':st==='failed'?'对照未过':st==='blocked'?'已拦截':'长期保留';
  const steps=['发现假设','沙箱对照','影子试跑','有限试用','独立验证',endLabel];
  return `<div class="evo-ladder">${steps.map((name,i)=>{
    let cls='evo-step';
    if(st==='graduated')cls+=' done';
    else if(endWarn&&i===5)cls+=' warn';
    else if(i<cur)cls+=' done';
    else if(i===cur)cls+=endWarn?' warn':' active';
    return `<div class="${cls}">${h(name)}</div>`;
  }).join('')}</div>`;
};
const renderInsightsBox=(insights,diagnosis,problem)=>{
  const list=Array.isArray(insights)?insights:[];
  const explanations=x=>{
    const notes=[...(x.hypotheses||[]).map(v=>[v.primary?'主要解释':'其他可能',v.text]),
      ...(x.counterexamples||[]).map(v=>['反例',v.text])];
    return notes.length?'<details><summary>'+(x.restraint?'暂缓变更 · 查看反例':'查看判断依据')+'</summary>'+
      notes.map(([label,text])=>'<p>'+label+' · '+h(prose(text,180))+'</p>').join('')+'</details>':'';
  };
  const cards=list.length
    ?`<div class="insight-grid">${list.map(x=>`<details class="insight-card"><summary><b>${h(prose(x.title||'待核反思洞察',96))}</b>${x.at?` <small>${date(x.at)}</small>`:''}</summary><p class="muted">${h(prose(x.reason||'',200))}</p>${x.next?`<small>建议下一步：<b>${h(prose(x.next,140))}</b></small>`:''}${explanations(x)}</details>`).join('')}</div>`
    :`<div class="probe-verdict muted-box"><b>当前暂无新的自主发现洞察</b><p class="muted">${problem?`最近诊断焦点：${h(problem.goal)}（${problem.count} 次）。`:''}有新的对话线索或空闲巡检结果时，会在这里显示。</p></div>`;
  const diagHtml=diagnosis?.goals?.length
    ?`<div class="actions" style="margin-top:6px">${diagnosis.goals.slice(0,4).map(g=>`<span class="badge violet">${h(g.title)} · ${g.count} 项</span>`).join('')}</div>`
    :'';
  return card('自主发现与反思洞察'+(list.length?' · '+list.length:''),'<small>空闲时自动检查，列出最近的线索。点开可看原因和反例，线索本身不会修改记忆。</small>'+cards+diagHtml);
};
Desk.prototype.progressPage=async function(mode='discover'){
  const g=await this.req('growth');
  this._lastGrowth=g;
  const {config:c,diagnosis={goals:[]},spent={daily:0,seconds:0,tokens:0},jobs=[],live,metrics:m={count:0,success:0,accuracy:0,ms:0,tokens:0},waiting=0,problem=null,methods={},insights=[]}=g;
  const graduatedCnt=jobs.filter(j=>j.state==='graduated').length;
  const shadowCnt=jobs.filter(j=>j.state==='shadow').length;
  const ceiling=this.info.cfg?.reflection?.daily??5;
  const quota=this.edit&&mode==='discover'?`<form class="actions" data-op="growth-options"><label class="actions">每 24 小时最多调整 <select name="daily" aria-label="成长次数" data-growth-limit>${Array.from({length:ceiling},(_,i)=>opt(i+1,(i+1)+' 次',Math.min(c.daily,ceiling))).join('')}</select></label><small>已用 ${spent.daily} 次${ceiling<5?' · 反思上限 '+ceiling+' 次':''}</small></form>`:'';
  const stats=[['待验 / 影子',waiting+(shadowCnt?' / '+shadowCnt:'')],['长期保留',graduatedCnt],['任务成功',m.count?percent(m.success):'待评价'],['滚动 24 小时调整',spent.daily+' / '+Math.min(c.daily,ceiling)]];
  if(quota)stats.pop();
  const controls=this.edit?btn(c.enabled?'暂停自主成长':'恢复自主成长','growth-options',{patch:{enabled:!c.enabled}},'primary'):'';
  const r=g.learning;
  const learning=r?`<div class="row"><div><b>独立对照 ${r.independent} 组</b> · ${r.misranked} 次正确依据未排首位 · ${r.missing} 次没有合适依据 · ${r.invalidated} 条评价已失效
    <br><small>${r.needed?'普通试验还缺 '+r.needed+' 组独立对照。':'普通试验已达到最低样本数，仍需验证净改善。'}没有合适依据时先补资料，重复问法不重复计分。</small></div>
    ${btn('核对交付与评价','page','recall','slim')}</div>`:'';
  const liveTitle=!c.enabled?'自主成长已暂停':this.info.paused?'反思已暂停':live&&jobs.some(j=>j.id===live&&j.state==='limited')?'策略有限试用中':shadowCnt?'策略影子试跑中':graduatedCnt?'已有长期保留策略 · 待机监控':'等待空闲与真实证据';
  const summary=`<section class="overview stack"><div class="row"><h2>${liveTitle}</h2>${controls}</div>
    ${problem?'<p>'+h(problem.goal)+' · '+problem.count+' 次</p>':''}
    <div class="metrics">${stats.map(([label,value])=>`<div class="metric"><small>${label}</small><b>${value}</b></div>`).join('')}</div>
    ${quota}${diagnosis.goals.length?'<p>待改进 · '+h(diagnosis.goals[0].title)+'，涉及 '+diagnosis.goals[0].count+' 项</p>':''}<details><summary>验证条件与任务表现</summary>${learning}<small>空闲时按授权和预算验证，恢复对话时暂停，退化时自动回滚。最近 ${m.count} 次任务评价 · 首位命中 ${m.count?percent(m.accuracy):'待评价'} · 平均召回 ${m.ms.toFixed(0)} 毫秒 · 平均用量上界 ${m.tokens.toFixed(0)} 词元。未评价的交付不计为成功。</small></details></section>`;
  if(mode==='discover'){
    return summary+renderInsightsBox(insights,diagnosis,problem);
  }
  const settings=this.edit?block('成长预算与手动指定方向',form('growth-options',`<div class="formgrid">${txt('daily','滚动 24 小时调整上限',c.daily,'number')}${txt('seconds','时间预算（秒）',c.seconds,'number')}${txt('tokens','词元预算',c.tokens,'number')}</div><small>24 小时预留 ${spent.seconds} 秒和 ${spent.tokens} 词元。调整上限不超过 5 次。${g.usage?.calls?'<br>后台模型调用 '+g.usage.calls+' 次，耗时 '+(g.usage.ms/1000).toFixed(2)+' 秒。已回报 '+g.usage.tokens+' 词元，另有 '+g.usage.unknown+' 次用量未知。仅统计模型返回的用量，不代表账单。':' 暂无后台模型用量记录。'}</small>`,'保存预算')+form('discover',selectBox('code','指定试验方向',Object.entries(methods).map(([k,[v]])=>[k,v])),'加入验证队列')):'';
  const stateBadge=j=>{
    const txtLabel=phase[j.state]||(j.verified?'已验证':j.state);
    if(j.state==='graduated')return `<span class="badge gold">${h(txtLabel)}</span>`;
    if(j.state==='shadow')return `<span class="badge violet">${h(txtLabel)}</span>`;
    return badge(j.verified&&j.state==='limited'?'有限试用 · 阶段达标':txtLabel,['failed','rolled','blocked','stopped','expired'].includes(j.state));
  };
  const tasks=jobs.map(j=>`<article class="item stack"><div class="row"><b>${h(j.goal)} · 第 ${j.version} 版</b>${stateBadge(j)}</div>
    ${renderEvoLadder(j)}
    <p>${h(j.hypothesis)}</p><small>${date(j.at)} · ${j.origin?'授权借鉴':'本库发现'} · 仅当前空间${j.uses!=null?' · 已试用 '+j.uses+' 次':''}</small>
    <p class="note">${h(j.reason||'等待空闲后执行对照。')}</p>${j.review?`<small>提出时有 ${j.review.independent} 组独立对照，其中 ${j.review.misranked} 组需改进排序。${j.revisit?'暂缓后需有新对照且至少四组才重新评估。':''}</small>`:''}${j.test?`<div>沙箱对照：命中 ${j.test.before} → ${j.test.after} / ${j.test.n}　退化 ${j.test.loss} 条</div>`:''}
    ${j.shadow?`<small>影子对照 · ${j.shadow.count} 组，改善 ${j.shadow.gain} 组，退化 ${j.shadow.loss} 组</small>`:''}
    ${j.state==='graduated'&&j.until?`<small>本空间保留至 ${date(j.until)}，负反馈触发回退</small>`:''}
    ${block('查看试验依据与实盘指标',`<p>${j.tasks?.length||0} 份本库任务评价。${j.actual?'试用后成功率 '+percent(j.actual.success)+' · 首位命中 '+percent(j.actual.accuracy):'尚无试用后评价'}。${h(j.rollback||'恢复原始排序')}。</p><small>${j.evidence?'发现依据 '+h(j.evidence):''}</small>`+describe(j.tasks||[]))}
    ${this.edit&&['limited','shadow','graduated'].includes(j.state)?btn('停用并回滚','stop-skill',{id:j.id}):''}</article>`).join('');
  return summary+settings+card('成长阶梯与策略版本 · '+jobs.length,tasks||empty('等待发现可验证的问题','在真实对话或记忆库召回页记录反馈后，策略将按「发现 → 沙箱 → 影子 → 试用 → 长期保留」推进。'));
};
Desk.prototype.linksPage=async function(){
  const {split:branches,merge}=this.edit?await this.req('partitions'):{split:[],merge:[]};
  const hints=[...branches.map(r=>r.title+' 可按子主题分开查看 · '+r.subs.join('、')),...merge.map(r=>r.sub+' 交叉出现在 '+r.titles.join('、'))];
  const {rows,page,n,kinds}=await this.req('connections',this.filter);
  const filter=`<form class="filter" data-op="filter">${txt('q','搜索关联内容',this.filter.q,'text',false)}${selectBox('kind','关系类型',[['','全部'],...kinds.map(k=>[k,edgeName(k)])],this.filter.kind)}${submit('筛选')}</form>`;
  const list=rows.map(e=>`<article class="item stack"><div class="actions">${detailButton(e.src,prose(e.from).slice(0,30))} → ${detailButton(e.dst,prose(e.to).slice(0,30))}</div><div class="row">${badge(edgeName(e.kind))+badge(e.inferred?'推断线索':'证据关联')}${badge(e.current?'当前有效':'需复核',!e.current)}<small>权重 ${e.w.toFixed(2)} · ${date(e.at)}</small></div>
  <div>${e.evidence.length?e.evidence.map(v=>detailButton(v.id,'查看依据 · 第 '+v.version+' 版')).join(''):'缺少独立来源，仅作线索'}</div></article>`).join('');
  return (hints.length?block('主题拆分与合并建议',hints.map(x=>'<p>'+h(x)+'</p>').join('')):'')+await this.candidatesPanel()+split(card('有向关系 · '+n,filter+(list||empty())+`<div class="actions">${page?btn('上一页','offset',{page:page-1}):''}${(page+1)*25<n?btn('下一页','offset',{page:page+1}):''}</div>`),card('如何阅读','<p>箭头表示记录方向。共现和主题相似不能证明因果。可在星图查询完整路径。</p>'+btn('前往星图','page','atlas'))+'<div id="detail"></div>');
};
Desk.prototype.sharing=async function(){
  const {jobs,shares,offers,methods}=await this.req('growth');
  const others=this.catalog.entries.filter(x=>x.id!==this.library);
  const own=jobs.filter(j=>!j.origin&&['limited','graduated','rolled'].includes(j.state));
  const prompt=`<p>仅分享经验证的方法类型或失败提醒。接收库看不到记忆、对话与评分。撤销或版本变化后，接收方停止使用。</p>`;
  const grant=others.length&&own.length&&this.edit?form('offer',selectBox('target','接收库',others.map(x=>[x.id,x.name]))+selectBox('job','允许借鉴的版本',own.map(j=>[j.id,j.goal+' · 第 '+j.version+' 版']))+selectBox('level','授权范围',[['inspect','只读方法'],['trial','允许独立试验']])+txt('hours','有效小时，最多 168',24,'number'),'单向授权'):'';
  return card('跨库方法借鉴',prompt+grant+shares.map(x=>`<div class="row">${h(x.target)} · ${h((methods[x.code]?.[0]||'组合验证策略'))} ${x.revoked?'已撤回':this.edit?btn('撤回授权','withdraw',{id:x.id}):''}</div>`).join('')+
    (offers.map(x=>`<div class="item"><b>${h(x.source)} · ${h((methods[x.code]?.[0]||'组合验证策略'))} · 第 ${x.version} 版</b><p>${x.failure?'失败提醒 · ':''}${h((methods[x.code]?.[1]||'只借鉴分支条件，在当前库重新验收。'))}</p><small>${date(x.expires)} 截止</small>${this.edit&&x.level==='trial'?btn('本库验证','borrow',{id:x.id}):''}</div>`).join('')||empty('暂无外部借鉴','默认各库互相独立。')));
};
Desk.prototype.modelPage=async function(){
  if(!this.edit)return '';
  const {items,bindings}=await this.req('models'),services=await this.req('services');
  const list=services.map(x=>'<div class="item"><b>'+h(x.label)+'</b><small>'+h(x.origin)+'</small><div class="actions">'+x.models.map(m=>btn('选用 '+m,'preset',{service:x.id,model:m})).join('')+'</div></div>').join('');
  const roles=[['generate','探索方案'],['reflect','独立反思'],['extract','资料提炼']];
  const editor=(x={})=>form('model',`<div class="formgrid">${x.id?hiddenValue('id',x.id)+hiddenValue('version',x.version):hiddenValue('id','slot-'+crypto.randomUUID())}${txt('name','显示名称',x.name)}${selectBox('kind','连接方式',[['dsh','DSH 已连接服务'],['ollama','本机 Ollama'],['api','已授权接口']],x.kind)}${txt('provider','已授权服务名',x.provider||'agnes')}${txt('model','模型名',x.model||'agnes-3.0-flash')}${txt('context','上下文容量',x.context||8192,'number')}${selectBox('port','本机模型端口',[[11434,'11434'],[12648,'12648']],x.port)}${selectBox('enabled','可用状态',[['yes','启用'],['no','停用']],x.enabled===false?'no':'yes')}</div>`+
    roles.map(([k,l])=>`<label><input type="checkbox" name="${k}" ${!x.roles||x.roles.includes(k)?'checked':''}>${l}</label>`).join(''),'保存并重新核验');
  return card('模型管理','<p>连接 DSH 时请先用目标模型完成一次对话。外部接口只按管理员授权的服务名和用途调用，页面不收集密钥。</p>'+
    (list?block('已授权服务',list):'')+'<div id="preset"></div>'+items.map(p=>`<div class="item"><div class="row"><b>${h(p.name)}</b>${badge(p.enabled?p.checked?'已核验':'待验证':'停用')}${p.enabled?btn('测试连接','model-test',{id:p.id}):''}</div>${block('编辑模型',editor(p))}</div>`).join('')+block('添加模型',editor(this.servicePreset))+
    roles.map(([k,l])=>form('assign',hiddenValue('role',k)+selectBox('id',l,[['','继承宿主默认'],...items.filter(p=>p.roles.includes(k)).map(p=>[p.id,p.name+(p.checked?'':'（待验证）')])],bindings[k]),'应用到'+l)).join(''));
};
