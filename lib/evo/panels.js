const picker=(name,title,id='',value='')=>`<label>${h(title)}<input name="${name}" data-pick="choice-${name}-${title.length}" list="choice-${name}-${title.length}" data-selected="${h(id)}" value="${id?h(value):''}" autocomplete="off" required placeholder="输入关键词或点选星点"><datalist id="choice-${name}-${title.length}"></datalist></label>`;
Desk.prototype.chosen=async function(field){
  if(field.dataset.selected)return field.dataset.selected;
  const q=field.value.trim(),data=await this.req('lookup',{q,share:field.name==='ids'});
  const exact=data.filter(x=>x.claim===q),rows=exact.length?exact:data;
  if(!q||rows.length!==1)throw Error('请从匹配的记录中点选一条，或使用更精确的名称。');
  return rows[0].id;
};
Desk.prototype.warning=function(op,a){
  const effects={'adapt':'处理当前建议，可能影响强度和归档。可从批次账本撤销。','review-link':a.accept?'将两条记录加入关联，保留来源和版本。':'撤销该关联，保留历史依据。',
    'import-review':a.accept?'确认将审核内容按外部资料导入当前空间？':'确认不采纳本条申请？',
    'withdraw-document':'将撤回该外部原文并归档。撤回后原文及派生片段、结论都将失效，不再作为可用依据；历史版本留痕不会物理删除，且归档后不可直接改写或一键恢复。',
    'withdraw-capture':'归档原文，停止使用来源派生的事实和线索。','collect':'更改后续自动采集范围，已保存的原文保留。','lifecycle':a.action==='archive'?'暂停目标空间并撤销已有授权。恢复后需重新授权。':'更新目标空间，保持旧授权关闭。',
    approve:'将按所选审核方案执行修改并留痕。执行后如对象无后续变更支持撤销。'+(a?.summaryText?'\n'+a.summaryText:''),
    undo:'将撤销该方案的执行结果（如更正方案将恢复原记录并把新记录归档）；若对象已有后续修改，服务端将拒绝撤销。',
    service:'仅变更后台许可。独立服务仍须在本机手动启动。','save-copy':'在本库目录保存一套独立副本，其中包含原始记忆。',
    attention:'仅修改本空间的自动参考范围，不会删除任何记录，也不改变其他库或空间设置。'+(a?.diffText?'\n'+a.diffText:''),
    undoCard:'撤销该主题卡的本次提炼（恢复至上一版本或归档），原记忆保持不变。',
    'fill-vectors':'作用于当前空间「'+this.info.name+'」：将复用已有有效向量，仅对缺失或已变更的符合条件记忆调用本机 BGE-M3 补算（完成前不影响现有活动代次，不会自动开启语义开关）。',
    rebuild:'作用于当前空间「'+this.info.name+'」：将忽略现有向量并全部重新调用本机 BGE-M3 计算（覆盖完整时通常无需重建；完成前不影响现有活动代次）。',
    config:a?.global?(a.reset==='undo'?'将撤销当前物理库（全部空间）的上一次资源配置（撤销前会先核对是否已有其他窗口改动）。':'此修改将作用于当前物理库内的全部空间，并回读确认实际生效值。'+(a?.diffText?'\n'+a.diffText:'')):'将更新当前空间的参数配置并回读确认。',
    explore:'只在发现外部文档无法提炼且资源充足时，向 npm 查询固定的公开包名。不会上传资料。',catalogue:'从固定 npm 目录取得公开包进行静态审核。不会发出记忆或执行包内代码。',permit:'按所选方向、范围和期限授予只读能力。',revert:'恢复该批写入前的状态。'};
  const scope=this.catalog.entries.find(x=>x.id===this.library)?.name;
  const target=[...this.info.spaces,...this.info.retired].find(x=>x.id===a.target)?.name;
  return [scope+' · '+this.info.name+(target?' → '+target:''),effects[op]||'将更新本空间中的所选内容并保留操作记录。','确认继续吗？'].join('\n');
};
Desk.prototype.modulePanel=function(page){
  if(!this.edit)return '';
  if(page==='memory'){
    const t=new Date(),str=new Date(t-t.getTimezoneOffset()*60000).toISOString().slice(0,16);
    return block('按时点回看',form('at',txt('q','关键词','','text',false)+`<div class="formgrid">${txt('known','当时已经知道',str,'datetime-local')}${txt('valid','事实何时有效',str,'datetime-local')}</div>`,'查找当时的依据')+'<div id="past"></div>');
  }
  if(page==='docs'){
    const state=this.info.capture||{mode:this.info.collect?'user':'off'};
    const modes={off:'关闭',important:'明确要求记住',user:'用户原话',exchange:'原话与公开回复'};
    const actions=state.blocked?'<small>'+h(state.blocked)+'，本空间不采集。</small>':
      Object.entries(modes).map(([mode,label])=>state.mode===mode?badge(label):btn(label,'collect',{mode},'slim')).join('');
    return `<div class="stack"><div class="actions"><b>对话采集</b>${actions}</div>
      <small>新资料会按原文归组，关联相同主张并去重提炼。仅已采集的用户原话中明确的物品颜色、形状、材质可自动记为事实，外部资料仅生成待核候选。明确要求模式识别以“请记住”“帮我记下”等开头的原话。跳过临时会话、敏感内容与工具返回。停止后已存资料保留。</small>
      <div class="actions">${btn('整理旧资料','historyPreview',{},'slim')}<small>空闲时自动分批整理旧片段，只提炼知识，不追认旧记忆。也可手动预览。</small></div></div>`+
    block('检查公开资料处理能力','<p>仅查询固定公开包名。下载后单独检查签名、许可与风险，绝不运行或安装包内代码。</p>'+
      btn(this.info.discovery.enabled?'停用自动查询':'允许自动查询','explore',{enabled:!this.info.discovery.enabled})+
      this.info.discovery.reports.map(({topic,purpose,existing,name,review:r})=>`<details><summary>${h(purpose)} · ${h(name)} · ${h(r?.decision||'未检查')}</summary>
        <p>${h(existing)}</p>${r?`<p>${h(r.version)} · ${h(r.license)} · ${r.files} 个文件 · ${r.dependencies} 个依赖</p>
        <p>${h(r.provenance||'来源待核')} · ${h(r.runtime?.engine||'宿主要求未知')} · ${h(r.runtime?.isolation||'仅静态检查')}</p>
        <p>${h(r.risks.join('、')||'未发现已知风险，仍须人工审核。')}</p>
        ${r.readme?.sections.length?'<p>公开说明目录 · '+h(r.readme.sections.join(' / '))+'</p>':''}`:''}
        ${btn('检查 '+name,'catalogue',{topic})}</details>`).join(''));
  }
  return '';
};
Desk.prototype.detailTools=function(x,current){
  if(!this.edit)return '';
  const data={id:x.id,version:x.version};
  if(x.kind==='document'&&x.zone==='external'&&current)return btn('撤回外部资料','withdraw-document',data);
  if(x.kind==='document'&&x.zone==='internal'&&current)return btn('撤回这份内部原文','withdraw-capture',data);
  if(!current||['core','entity','document'].includes(x.kind))return '';
  return block('主题与关联',form('topic-label',hiddenValue('id',x.id)+hiddenValue('version',x.version)+txt('title','主主题')+
    txt('sub','子主题','','text',false)+txt('tags','交叉标签，用逗号分隔','','text',false),'固定归类')+
    btn('解除固定','topic-label',{...data,unlock:true})+btn('查找相关记录','suggest-links',data));
};
Desk.prototype.candidatesPanel=async function(){
  const list=await this.req('link-candidates',{q:this.filter.q||''});
  if(!list.length)return '';
  return block('关联建议与审核 · '+list.length,list.map(r=>`<article class="item stack"><div class="row">${badge(r.state==='accepted'?'已核实':'待核实',r.state!=='accepted')}${badge(r.kind)}<small>${date(r.since)} 起 · ${r.until?date(r.until)+' 截止':'未设截止'}</small></div>
    <div>${detailButton(r.src,prose(r.from))} ↔ ${detailButton(r.dst,prose(r.to))}</div>
    <p>${h(r.reason)} · 匹配 ${percent(r.score)}，只表示关联。</p>
    ${this.edit?'<div class="actions">'+(r.state==='pending'?btn('确认关联','review-link',{ticket:r.ticket,accept:true}):'')+btn(r.state==='pending'?'忽略':'撤销','review-link',{ticket:r.ticket,accept:false})+'</div>':''}</article>`).join(''),true);
};
Desk.prototype.scopePanel=function(){
  const current=this.catalog.entries.find(x=>x.id===this.library),items=this.info.spaces;
  return card('浏览库 · '+current.name,`<p>当前查看 ${h(this.info.name)}。已有会话按原始工作区绑定。在此库新建的会话绑定到 ${h(items.find(x=>x.id===current.space)?.name||'主记忆')}。</p>`+
    (!this.edit?'':block('空间生命周期',items.map(x=>`<div class="item">${form('lifecycle',hiddenValue('action','rename')+hiddenValue('target',x.id)+txt('name','显示名称',x.name),'保存名称')}
      ${[this.space,current.space,'default'].includes(x.id)?'':btn('归档此空间','lifecycle',{action:'archive',target:x.id,confirm:x.id})}</div>`).join('')+
      this.info.retired.map(x=>`<div class="row item">${h(x.name)}${btn('恢复并保持暂停','lifecycle',{action:'restore',target:x.id,confirm:x.id})}</div>`).join(''))));
};
Desk.prototype.systemPanel=async function(){
  if(!this.edit)return '';
  this._refreshStage='读取运行与备份状态';
  const x=await this.req('health'),q=x.queue||{};
  const mode={low:'前台优先，低速继续',paused:'等待资源',active:'正在处理',done:'已完成',waiting:'等待续跑'};
  return card('运行与备份',`<div class="row">${badge(mode[q.state]||'暂无后台任务')}<small>可用内存 ${x.free} MiB · 可用磁盘 ${Math.floor(x.disk/1024)} GiB · CPU ${x.busy==null?'等待采样':x.busy+'%'} · 首段 ${x.latency==null?'未采集':Math.round(x.latency)+' ms'}</small></div>
    <p>已检查 ${q.completed||0} 条。独立后台${x.independent?'获准':'关闭'}，${Date.now()/1000-x.service<60?'正在运行':'未检测到进程'}。关闭 DSH 后仅手动启动的独立服务可继续。</p>
    <div class="actions">${btn(x.independent?'关闭独立后台':'允许独立后台','service',{enabled:!x.independent})}${this.catalog.maintain?btn('备份当前物理库','physical',{action:'backup'}):btn('备份当前物理库','save-copy',{confirm:this.library})}${btn('查看可用模型','loadModels')}</div><div id="sources"></div>`);
};
