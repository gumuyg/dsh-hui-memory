const selectBox=(name,label,items,selected)=>`<label>${h(label)}<select name="${name}">${items.map(([id,name])=>opt(id,name,selected)).join('')}</select></label>`;
const hiddenValue=(name,value)=>`<input type="hidden" name="${name}" value="${h(value)}">`;
const phase={queued:'已排队',waiting:'等待证据',testing:'沙箱对照中',limited:'限量试用',rolled:'已回滚',failed:'未通过',blocked:'已拦截'};
const word={...labels,...phase,...kinds,...STATUS_TEXT,reported:'转述记录',disputed:'有争议',firsthand:'亲历',inference:'推断',memory:'本地记忆',internal:'内部资料',external:'外部资料',operator:'手动录入',agent:'会话提议',reviewer:'人工审核',replay:'回放',reflection:'反思',recall:'检索',injection:'注入',brain:'大脑',docs:'资料',config:'设置',execute:'执行方案',controls:'权限调整',undo:'撤回',diagnose:'分析事件',propose:'生成建议',restore:'恢复备份',discover:'发现问题',reindex:'重建索引',share:'分享方法',withdraw:'撤回授权',outcome:'任务评价',model:'模型配置','undo-replay':'撤销回放','growth-config':'调整成长预算','growth-cost':'预留试验资源',light:'轻量',standard:'标准',deep:'深度',past:'过去',future:'将来',present:'当前',source:'来源',feedback:'任务评价'};
const translate=(k,other='其他操作')=>Object.hasOwn(word,k)?word[k]:/[\u4e00-\u9fff]/.test(k)?k:other;
const technical=v=>/(?:```|(?:^|\s)(?:export |import .+ from |function\s+\w+\s*\(|(?:const|let|var)\s+[^=]+=|(?:node|npm|git|npx|powershell|cmd|python)\s+|[A-Za-z]:[\\/])|<\/?[a-z][\w-]*[ >]|[{,]\s*["'][^"']+["']\s*:|=>\s*[{(]|<\|?tool_|^#!|(?:SELECT|INSERT|UPDATE)\s+\S+\s+(?:FROM|INTO|SET))/im.test(String(v));
const prose=v=>technical(v)?'含技术内容，原文已收起':String(v??'');
const titlesZh={id:'编号',version:'版本',claim:'主张',body:'内容',source:'来源',kind:'类型',at:'记录时间',ts:'版本时间',confidence:'可信度',importance:'重要性',strength:'强度',status:'状态',before:'先前',after:'调整后',signal:'评价',result:'结果',actor:'执行方',type:'事件',reason:'原因',evidence:'证据',object:'对象',target:'目标',zone:'分区',module:'模块',locator:'原文位置',truth:'依据',current:'是否有效',src:'起点',dst:'终点',w:'权重',scope:'范围',expires:'有效至',state:'进度',space:'空间',query:'问题',summary:'摘要',done:'已完成',total:'总数',method:'方法',model:'模型',dim:'维度',count:'数量',missing:'待建',active:'已启用',details:'详情',provider:'服务',versionId:'版本号',offset:'已处理',accepted:'已接收',discarded:'未采信',byRule:'规则提取',failure:'异常',positive:'有效',negative:'误召',op:'操作',weight:'关联度',from:'来自',to:'指向',assessment:'评估',preview:'对照',position:'排名',score:'得分',usage:'使用情况',extra:'补充',tasks:'任务',rollbacks:'回退',ids:'范围',text:'说明',name:'名称',original:'原文',value:'值',why:'理由',task:'任务',note:'备注',record:'记录',memoryId:'记忆编号',memo:'备注',decision:'判断',direction:'方向'};
function describe(x,level=0){
  if(x==null||x==='')return '—';
  if(typeof x!=='object')return typeof x==='boolean'?(x?'是':'否'):h(prose(translate(x,x)));
  if(level>3)return '另有证据';
  if(Array.isArray(x))return x.slice(0,36).map(v=>'<div class="item">'+describe(v,level+1)+'</div>').join('')||'暂时没有记录';
  const fields=Object.entries(x).filter(([k])=>Object.hasOwn(titlesZh,k)||/[一-龥]/.test(k));
  return fields.length?'<dl>'+fields.map(([k,v])=>' <dt>'+h(titlesZh[k]||k)+'</dt><dd>'+(['at','ts','expires','起始','截至'].includes(k)&&v?date(v):describe(v,level+1))+'</dd>').join('')+'</dl>':'已保存在本地审计记录中';
}
const percent=n=>Math.round(n*100)+'%';
Desk.prototype.progressPage=async function(){
  const {config:c,spent,jobs,live,metrics:m,waiting,problem,methods}=await this.req('growth');
  const stats=[['待验任务',waiting],['任务成功',m.count?percent(m.success):'待评价'],['首位命中',m.count?percent(m.accuracy):'待评价'],['当日调整',spent.daily+' / '+c.daily]];
  const controls=this.edit?btn(c.enabled?'暂停自主成长':'恢复自主成长','growth-options',{patch:{enabled:!c.enabled}},'primary'):'';
  const summary=`<section class="overview stack"><div class="row"><h2>${c.enabled?(this.info.paused?'反思已暂停':live?'策略试用中':'等待空闲与证据'):'自主成长已暂停'}</h2>${controls}</div>
    <p>${problem?h(problem.goal)+' · '+problem.count+' 次。':''}空闲满 5 分钟后安排试验。回到对话时保留进度，出现退化立即撤回。</p>
    <div class="metrics">${stats.map(([label,value])=>`<div class="metric"><small>${label}</small><b>${value}</b></div>`).join('')}</div>
    <small>最近 ${m.count} 次独立评价 · 平均召回 ${m.ms.toFixed(0)} 毫秒 · 平均用量上界 ${m.tokens.toFixed(0)} 词元。未评价的交付不计为成功。</small></section>`;
  const settings=this.edit?block('任务与预算',form('growth-options',`<div class="formgrid">${txt('daily','滚动 24 小时调整上限',c.daily,'number')}${txt('seconds','时间预算（秒）',c.seconds,'number')}${txt('tokens','词元预算',c.tokens,'number')}</div><small>当前已预留 ${spent.seconds} 秒和 ${spent.tokens} 词元。调整上限不超过 5 次。</small>`,'保存预算')+form('discover',selectBox('code','指定试验方向',Object.entries(methods).map(([k,[v]])=>[k,v])),'加入验证队列')):'';
  const tasks=jobs.map(j=>`<article class="item stack"><div class="row"><b>${h(j.goal)} · 第 ${j.version} 版</b>${badge(j.verified?'已验证':phase[j.state],['failed','rolled','blocked'].includes(j.state))}</div>
    <p>${h(j.hypothesis)}</p><small>${date(j.at)} · ${j.origin?'授权借鉴':'本库发现'} · 仅当前空间</small>
    <p class="note">${h(j.reason||'等待空闲后执行对照。')}</p>${j.test?`<div>命中 ${j.test.before} → ${j.test.after} / ${j.test.n}　退化 ${j.test.loss} 条</div>`:''}
    ${block('查看试验依据',`<p>${j.tasks?.length||0} 份本库任务评价。${j.actual?'试用后成功率 '+percent(j.actual.success):'尚无试用后评价'}。${h(j.rollback)}。</p><small>${j.evidence?'发现依据 '+h(j.evidence):''}</small>`+describe(j.tasks||[]))}
    ${this.edit&&j.state==='limited'?btn('停用并回滚','stop-skill',{id:j.id}):''}</article>`).join('');
  return summary+settings+card('目标与技能版本',tasks||empty('等待发现可验证的问题','在记忆库的召回页提交任务评价，结论会保留在当前空间。'));
};
Desk.prototype.linksPage=async function(){
  const {rows,page,n,kinds}=await this.req('connections',this.filter);
  const filter=`<form class="filter" data-op="filter">${txt('q','名称或编号',this.filter.q,'text',false)}${selectBox('kind','关系类型',[['','全部'],...kinds.map(k=>[k,edgeName(k)])],this.filter.kind)}${submit('筛选')}</form>`;
  const list=rows.map(e=>`<article class="item stack"><div class="actions">${detailButton(e.src,prose(e.from).slice(0,30))} → ${detailButton(e.dst,prose(e.to).slice(0,30))}</div><div class="row">${badge(edgeName(e.kind))}${badge(e.current?'当前有效':'需复核',!e.current)}<small>权重 ${e.w.toFixed(2)} · ${date(e.at)}</small></div>
  <div>${e.evidence.length?e.evidence.map(v=>detailButton(v.id,'查看依据 · 第 '+v.version+' 版')).join(''):'缺少独立来源，仅作线索'}</div></article>`).join('');
  return split(card('有向关系 · '+n,filter+(list||empty())+`<div class="actions">${page?btn('上一页','offset',{page:page-1}):''}${(page+1)*25<n?btn('下一页','offset',{page:page+1}):''}</div>`),card('如何阅读','<p>箭头表示记录方向。共现和主题相似不能证明因果。可在星图查询完整路径。</p>'+btn('前往星图','page','atlas'))+'<div id="detail"></div>');
};
Desk.prototype.sharing=async function(){
  const {jobs,shares,offers,methods}=await this.req('growth');
  const others=this.catalog.entries.filter(x=>x.id!==this.library);
  const own=jobs.filter(j=>!j.origin&&['limited','rolled'].includes(j.state));
  const prompt=`<p>仅分享经验证的方法类型或失败提醒。接收库看不到记忆、对话与评分。撤销或版本变化后，接收方停止使用。</p>`;
  const grant=others.length&&own.length&&this.edit?form('offer',selectBox('target','接收库',others.map(x=>[x.id,x.name]))+selectBox('job','允许借鉴的版本',own.map(j=>[j.id,j.goal+' · 第 '+j.version+' 版']))+selectBox('level','授权范围',[['inspect','只读方法'],['trial','允许独立试验']])+txt('hours','有效小时，最多 168',24,'number'),'单向授权'):'';
  return card('跨库方法借鉴',prompt+grant+shares.map(x=>`<div class="row">${h(x.target)} · ${h(methods[x.code][0])} ${x.revoked?'已撤回':this.edit?btn('撤回授权','withdraw',{id:x.id}):''}</div>`).join('')+
    (offers.map(x=>`<div class="item"><b>${h(x.source)} · ${h(methods[x.code][0])} · 第 ${x.version} 版</b><p>${x.failure?'失败提醒 · ':''}${h(methods[x.code][1])}</p><small>${date(x.expires)} 截止</small>${this.edit&&x.level==='trial'?btn('本库验证','borrow',{id:x.id}):''}</div>`).join('')||empty('暂无外部借鉴','默认各库互相独立。')));
};
Desk.prototype.modelPage=async function(){
  if(!this.edit)return '';
  const {items,bindings}=await this.req('models');
  const roles=[['generate','探索方案'],['reflect','独立反思'],['extract','资料提炼']];
  const editor=(x={})=>form('model',`<div class="formgrid">${x.id?hiddenValue('id',x.id)+hiddenValue('version',x.version):txt('id','本地编号（字母或数字）')}${txt('name','显示名称',x.name)}${selectBox('kind','连接方式',[['dsh','DSH 已连接服务'],['ollama','本机 Ollama'],['api','已授权接口']],x.kind)}${txt('provider','已授权服务名',x.provider||'agnes')}${txt('model','模型名',x.model||'agnes-3.0-flash')}${txt('context','上下文容量',x.context||8192,'number')}${selectBox('port','本机模型端口',[[11434,'11434'],[12648,'12648']],x.port)}${selectBox('enabled','可用状态',[['yes','启用'],['no','停用']],x.enabled===false?'no':'yes')}</div>`+
    roles.map(([k,l])=>`<label><input type="checkbox" name="${k}" ${!x.id||x.roles.includes(k)?'checked':''}>${l}</label>`).join(''),'保存并重新核验');
  return card('模型管理','<p>连接 DSH 时请先用目标模型完成一次对话。外部接口只按管理员授权的服务名和用途调用，页面不收集密钥。</p>'+
    items.map(p=>`<div class="item"><div class="row"><b>${h(p.name)}</b>${badge(p.enabled?p.checked?'已核验':'待验证':'停用')}${p.enabled?btn('测试连接','model-test',{id:p.id}):''}</div>${block('编辑模型',editor(p))}</div>`).join('')+block('添加模型',editor())+
    roles.map(([k,l])=>form('assign',hiddenValue('role',k)+selectBox('id',l,[['','继承宿主默认'],...items.filter(p=>p.roles.includes(k)).map(p=>[p.id,p.name+(p.checked?'':'（待验证）')])],bindings[k]),'应用到'+l)).join(''));
};
