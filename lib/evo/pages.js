const planNames={focus:'优化主题卡摘录顺序',resolve:'采信这条资料主张',confirm:'确认待核记忆',correct:'更正正文',classify:'调整分区',protect:'设为保护',archive:'归档',core:'变更人格核心',tune:'调整排序权重'};
const labels={used:'有效使用',wrong:'误召反馈',delivery:'上下文交付',result:'检索结果',miss:'无命中',conflict:'存在冲突',duplicate:'重复',floor:'触底',settled:'已结算',executed:'已执行',pending:'待核',done:'已完成',rejected:'已驳回',undone:'已撤销',created:'新增',indexed:'已索引',weak:'需核验',stale:'引用变动',degraded:'降级'};
const detailButton=(id,title=id)=>btn(title,'inspect',{id},'slim');
const jsonBlock=(title,x)=>`<details><summary>${h(title)}</summary>${dump(x)}</details>`;
Desk.prototype.render=async function(page){
  this.rows=[];
  const {counts,cfg,paused,auto}=this.info;
  const total=fn=>counts.filter(fn).reduce((n,x)=>n+x.n,0);
  const metric=(name,n)=>`<div class="metric"><small>${name}</small><b>${n.toLocaleString('zh-CN')}</b></div>`;
  if(page==='links')return this.linksPage();
  if(page==='atlas')return this.mapMarkup();
  if(page==='reflection'||page==='recall'){
    const {events,plans,receipts}=await this.req('review');
    if(page==='recall'){
      const search=`<form class="filter" data-op="search"><input name="q" required placeholder="输入主题或日期，如 2026-05-01" aria-label="检索词">${submit('混合检索')}</form><div id="hits">${empty('查找与任务有关的证据','支持关键词、日期、关系和已启用的本机向量。')}</div>`;
      const evaluation=r=>this.edit&&r.result.experiment?block('评价任务结果',form('outcome',hiddenValue('task',r.task)+selectBox('success','任务完成情况',[['yes','成功'],['no','未完成']])+selectBox('vote','用户评价',[['1','有帮助'],['-1','无帮助']])+selectBox('correct','最有价值的依据',[['','没有合适依据'],...r.result.experiment.options.map(id=>[id,id.slice(0,12)])]),'提交独立评价')):'';
      const log=receipts.map(r=>`<div class="item">${tag(date(r.at),r.result.bytes+' 字节')}${r.result.plan?badge(translate(r.result.plan.level)+' · 上限 '+r.result.plan.tokens):''}${evaluation(r)}${r.result.shown.map(x=>`<div class="actions">${detailButton(x.id,x.id.slice(0,12)+' · v'+x.version)}${this.edit?[1,-1].map(signal=>btn(signal>0?'有用':'误召','rate',{signal,object:x.id,task:r.task},'slim')).join(''):''}</div>`).join('')}</div>`).join('');
      return split(card('任务检索',search)+card('注入回执与反馈',log||empty('暂无可反馈的本地记录','只有真实会话交付后的记录才能收到反馈。')),'<div id="detail"></div>');
    }
    const actions=this.edit?`<div class="actions">${btn('分析新事件','reflect',{},'primary')}${btn(paused?'恢复反思':'暂停反思','controls',{paused:!paused})}</div>`:'';
    const list=plans.map(p=>`<div class="item"><div class="row"><b>${planNames[p.kind]} · v${p.version}</b>${badge(labels[p.state],p.state==='pending')}</div>
      <small>${h(p.target)} · ${date(p.created)}</small><p>原值　${h(prose(p.preview.before))}\n建议　${h(prose(p.preview.after))}</p>
      ${p.assessment?'<p class="note">模型建议 · '+h(prose(p.assessment.reason))+'</p>':''}
      ${p.outcome?tag('有用 '+p.outcome.positive+' · 误召 '+p.outcome.negative,'执行后新反馈'):''}${jsonBlock('方案编号、评估与依据',p)}
      <div class="actions">${this.edit?(p.state==='pending'?btn('审核并执行','approve',{id:p.id},'primary')+btn('驳回','reject',{id:p.id}):p.state==='done'?btn('撤销执行','undo',{id:p.id}):''):''}</div></div>`).join('');
    return await this.progressPage()+split(card('审核队列',actions+`<div class="actions">${badge(auto?.mode==='ordinary'?'允许调权与卡片优化':auto?'限时授权':'仅人工审核')}${badge(paused?'已暂停':'自动反思',paused)}</div><small>消费至事件 #${this.info.cursor}　每日上限 ${cfg.reflection.daily} 次</small>`+(list||empty('没有待处理方案','可从记忆详情提交建议，或根据任务反馈生成方案。'))),
      card('最近事件',events.slice(0,12).map(x=>`<div class="item"><div class="row">${badge(translate(x.type,"已记录"))}<small>#${x.seq} · ${h(translate(x.module,"系统"))}</small></div>${jsonBlock(date(x.at),x)}</div>`).join('')||empty('尚无事件')));
  }
  if(page==='replay'){
    const {id,at,rows,picks,batches}=await this.req('preview');
    const show=rows.map(r=>`<div class="item">${h(r.id)}<div class="row">${badge(STATUS_TEXT[r.status],r.status==='archived')}<b>${r.from.toFixed(4)} → ${r.strength.toFixed(4)}</b></div><small>有效反馈 ${r.valid} · 成熟度 ${(100*r.maturity).toFixed(0)}% · 每小时 ${r.rate.toFixed(6)}</small></div>`).join('');
    return split(card('轻量回放 · 试算 '+rows.length+' 条',(this.edit&&rows.length?btn('核对并结算本批','replay',{at,id},'primary'):'')+(show||empty('当前没有待结算记忆','有新反馈，或距上次结算满 '+cfg.replay.hours+' 小时后再试。'))),
      card('深度回放',(this.edit?btn('提炼有依据的主题卡','deep'):'')+picks.map(x=>`<div class="item"><b>${h(prose(x.claim))}</b><small>价值 ${x.value.toFixed(3)} · 反馈 ${x.feedback} ${x.goal?'· 涉及目标':''}</small></div>`).join(''))+
      card('批次账本',batches.map(r=>`<div class="item">${h(translate(r.op))} · ${date(r.at)}<small>${r.target.slice(0,16)}</small>${this.edit&&r.op==='replay'&&!batches.some(b=>b.op==='undo-replay'&&b.target===r.target)?btn('撤销此批','revert',{id:r.target}):''}</div>`).join('')||empty()));
  }
  if(page==='resources'||page==='spaces'){
    const {vectors:v,grants,audit,providers,host,job}=await this.req('system');
    const active=host?.model&&Date.now()/1000-host.at<90;
    const services=card('DSH 后台模型',`<p>${active?h(host.provider)+' / '+h(host.model)+' · '+h(host.status):'等待审核宿主完成对话'}</p>
      <small>默认使用 agnes-3.0-flash。MiniMax 需在宿主中显式选用并完成验证。连续空闲 5 分钟且资源充足时评估方案。对话恢复即让出资源。模型只接收调权统计和手动提交的资料片段。</small>`+
      (job?jsonBlock('资料提炼进度 · '+({waiting:'等待空闲',working:'提炼中',done:'完成',changed:'模型已更换',failed:'未完成'})[job.state],job):'')+
      (providers.items.length?jsonBlock('旧版本机服务清单（不参与自动生成）',providers.items):''));

    const permission=this.edit?block('创建独立空间',form('create',txt('id','空间编号')+txt('name','显示名称'),'创建空间'))+
      block('单向授权 · 由本空间提供记录',form('permit',txt('reader','接收方空间编号')+txt('ids','本地记录 ID，用逗号分隔')+txt('hours','有效小时',24,'number')+
        '<select name="scope"><option value="read">仅查询</option><option value="inject">仅注入</option></select>','授予只读访问')+
        grants.map(g=>`<div class="item">${h(this.space)} → ${h(g.reader)} · ${g.scope==='read'?'仅查询':'仅注入'} · ${date(g.expires)} 失效 ${g.revoked?'已撤销':btn('撤销授权','revoke',{id:g.id})}${jsonBlock('范围',JSON.parse(g.refs))}</div>`).join(''))+
      block('自动执行范围',`<p class="note">${auto?.mode==='ordinary'?'普通记忆可以自动调权。须有可核对的反馈，验证不通过时自动停机。':auto?'仅限指定记录和授权时段。':'已停用，仅生成待审建议。'}</p><div class="actions">${auto?btn('停用自动执行','controls',{ordinaryMode:false}):btn('启用普通调权','controls',{ordinaryMode:true})}</div>`+
        form('auto',txt('ids','限定本地记录 ID，逗号分隔')+txt('hours','有效小时，最长 168',1,'number'),'改为限时授权')+(auto?.ids?dump(auto):'')):''; 
    if(page==='spaces')return split(card('当前库 · '+this.info.spaces.length+' 个空间',this.info.spaces.map(x=>`<div class="row item"><b>${h(x.name)}</b>${badge(x.id===this.space?'当前空间':'独立空间')}</div>`).join('')+permission),await this.sharing());
    return split(card('本机向量检索',`<div class="row">${badge(v.model.model+' · 1024 维')}${badge(cfg.resources.online?'语义已开启':'仅词面与关系')}</div>
      <p>覆盖 ${v.count} / ${v.total} · 待建 ${v.missing} · 旧向量 ${v.untrusted}</p><small>${h(v.model.endpoint)}　仅用审核库副本重建。</small>${jsonBlock('固定版本与最近任务',v)}
      <div class="actions">${this.edit?btn('连接测试','connection')+btn('补齐缺失向量','fill-vectors')+btn('重建审核库向量','rebuild'):''}</div>`)+services+await this.modelPage()+
      (this.edit?block('配置导入与导出',btn('导出无凭证配置','export')+form('import','<input type="file" name="file" accept=".json" required>','导入业务配置')+btn('恢复空间默认值','config',{reset:true})):''),card('数据库与迁移',`<p>当前库的版本和原文均独立保存。</p><small>在维护窗口对两库共同停写，再从独立副本恢复。历史版本、删除记录与切换后的更改需逐一核验。</small>${this.edit?btn('重建关键词索引','reindex'):''}`)+card('操作审计',audit.map(x=>`<div class="item">${h(translate(x.op))} · ${date(x.at)}${jsonBlock('详情',x)}</div>`).join('')||empty()));
  }
  let history='';
  if(page==='archive'&&this.edit){
    const {state='history',page:p=0}=this.legacy||{};
    const {counts,rows,exceptions={}}=await this.req('old-history',{state,page:p});
    if(Object.keys(counts).length||Object.keys(exceptions).length){
      const tabs=[['history','归属不明'],['review','冲突待审']].map(([k,label])=>btn(label+' '+(counts[k]||0),'legacy',{state:k,page:0},state===k?'primary':'')).join('');
      const prev=p?btn('上页','legacy',{state,page:p-1}):'';
      const next=(p+1)*20<counts[state]?btn('下页','legacy',{state,page:p+1}):'';
      history=card('旧版历史 · 独立保管',`<small>跨空间审核档案，已归属 ${counts.moved||0} 条。历史回执不参与召回、注入或反思。</small>${Object.keys(exceptions).length?`<p>已隔离的异常数据　未挂接关系 ${exceptions.links||0} 条 · 旧向量 ${exceptions.embedding_vectors||0} 条 · 删除标记 ${exceptions.tombstones||0} 条</p>`:''}<div class="actions">${tabs}${prev}${next}</div>`+
        rows.map(x=>jsonBlock('#'+x.id+' · '+x.record.op+' · '+x.why.join('、'),x.record)).join(''));
    }
  }
  const {rows,n,page:index}=await this.req('list',{group:page,...this.filter});this.rows=rows;
  const stats=page==='memory'?`<div class="metrics">${metric('空间记录',total(()=>true))}${metric('活跃',total(x=>x.status==='active'))}${metric('已保护',total(x=>x.status==='fixed'))}${metric('待核实',total(x=>x.status==='pending'))}</div>`:'';
  const choices=page==='docs'?{external:'外部资料',internal:'内部资料',document:'原始文档',passage:'资料片段',knowledge:'提炼知识'}:page==='brain'?{goal:'长期目标',core:'人格核心',card:'动态主题卡'}:STATUS_TEXT;
  const filter=`<form class="filter" data-op="filter"><input name="q" placeholder="在当前空间查找" aria-label="搜索" value="${h(this.filter.q)}"><select name="status" aria-label="筛选">${opt('','全部')+Object.entries(choices).map(([k,v])=>opt(k,v,this.filter.status)).join('')}</select>${submit('查询')}</form>`;
  const add=this.edit?({memory:form('remember','<label>类型<select name="kind">'+Object.entries(kinds).slice(0,6).map(([k,v])=>opt(k,v)).join('')+'</select></label>'+txt('claim','主张或标题')+area('body','原始内容'),'保存记忆'),
    brain:form('goal',txt('text','长期目标'),'保存目标'),
    docs:form('docs',txt('source','来源编号')+txt('title','资料标题')+txt('version','更新已有来源时填原版本','','number',false)+area('body','外部原文'),'核对并导入')+form('files','<label>批量导入 UTF-8 文本、Markdown<input name="files" multiple required type="file" accept=".txt,.md"></label>','开始导入')})[page]:'';
  const list=rows.map(x=>`<button class="record" data-record="${h(x.id)}" data-act="inspect" data-json="${h(JSON.stringify({id:x.id}))}"><div class="row">${badge(kinds[x.kind])}<b>${h(prose(x.claim))}</b><small>${h(STATUS_TEXT[x.status])}${x.current?'':' · 需核验'}</small></div><p class="cut">${h(prose(x.body))}</p><small>v${x.version}　${h(translate(x.source,'已保留原始出处'))}　${date(x.at)}</small></button>`).join('');
  return history+(add?`<section hidden id="add">${card('新增内容',add)}</section>`:'')+stats+split(card('',filter+`<div>${list||empty('这里还没有符合条件的记录','请检查筛选条件，或添加新的内容。')}</div><div class="row"><small>共 ${n} 条 · 第 ${index+1} 页</small><div class="actions">${index?btn('上一页','offset',{page:index-1}):''}${n>(index+1)*24?btn('下一页','offset',{page:index+1}):''}</div></div>`),'<div id="detail"></div>');
};
Desk.prototype.inspect=async function(id,scroll=true){
  const serial=this.serial=(this.serial||0)+1;
  const {x,current,versions,links,evidence,extraction}=await this.req('detail',{id});
  if(this.serial!==serial)return;
  const panel=this.$('#detail');
  if(!panel)return;
  this.el.querySelectorAll('[data-record]').forEach(el=>el.classList.toggle('sel',el.dataset.record===id));
  const choices=['archive'];
  if(x.kind==='knowledge'&&x.conflict&&x.zone!=='memory')choices.unshift('resolve');
  if(x.zone==='memory'&&['fact','experience','preference','goal','core'].includes(x.kind))choices.unshift('core');
  if(x.zone==='memory'&&Object.keys(kinds).slice(0,6).includes(x.kind))choices.unshift(x.status==='pending'?'confirm':'correct');
  if(current)choices.push('classify','protect');
  const controls=this.edit?form('proposal',`<input type="hidden" name="target" value="${h(id)}"><input type="hidden" name="version" value="${x.version}"><select name="kind">${choices.map(k=>opt(k,planNames[k],choices[0])).join('')}</select><textarea name="text" placeholder="填写更正内容、人格建议或分区编号"></textarea>`,'生成审核方案')+
    `<div class="actions">${x.zone==='memory'&&Object.keys(kinds).slice(0,6).includes(x.kind)?btn('提炼主题卡','distill',{ids:[id]}):''}${x.kind==='card'?btn('撤销提炼','undoCard',{id,version:x.version}):''}</div>`:'';
  const n=this.page==='atlas'&&this.g.nodes.find(n=>n.id===id);
  if(this.page==='atlas')panel.hidden=!scroll&&!this.map.detail;
  panel.innerHTML=(this.page==='atlas'?btn('关闭详情','closeDetail',{},'closeDetail'):'')+card('',`<div class="row">${badge(kinds[x.kind])}${badge(current?'有效依据':'失效或待核',!current)}</div><h2 class="body">${h(prose(x.claim))}</h2>
    <small>${h(x.id)}　v${x.version} · ${h(translate(x.truth))}<br>${date(x.at)} · ${h(translate(x.zone))} / ${h(translate(x.source,'已保留原始出处'))}</small><div class="body">${h(prose(x.body))}</div>
    ${technical(x.body)?block('按需查看原始材料','<div class="body">'+h(x.body)+'</div>'):''}
    <div class="tags">${badge('强度 '+x.strength.toFixed(2))}${badge('可信 '+x.confidence.toFixed(2))}${badge('使用 '+x.uses)}</div>
    ${n?`<p class="note">${h(n.basis)}<br>主区 ${h(n.regionKey)} · 交叉 ${h(n.cross.join(' / ')||'无')}</p><div class="actions">${btn('设为起点','mapFrom',{id})}${btn('设为终点','mapTo',{id})}</div>`:''}
    <div class="actions">${x.evidence.map(r=>detailButton(r.id,r.id.slice(0,12)+' · v'+r.version+' '+r.locator)).join('')}</div>
    ${this.edit&&x.kind==='document'&&current?'<div class="actions">'+btn('提交 DSH 提炼','extractAll',{id,version:x.version},'primary')+'<small>按段核对原文，可中断后重试。</small></div>':''}
    ${x.extra?.scope?jsonBlock('主体及时态、有效范围和否定依据',{主体:x.extra.subject,取值:x.extra.object,来源:x.source,时态:x.extra.scope.tense,否定:x.extra.scope.negative,多值:x.extra.scope.multi,起始:x.extra.scope.start,截至:x.extra.scope.end}):''}
    ${extraction?jsonBlock('提炼依据与模型摘要（仅旁注）',extraction):''}
    ${x.kind==='core'?'<p class="note">人格变化需要人工审核。历史版本在下方可查，撤销请前往反思页。</p>':''}
    ${evidence.length?jsonBlock('引用时的证据版本',evidence):''}${jsonBlock('原始结构与依据',x)}${jsonBlock('版本比较 · '+versions.length,versions)}${jsonBlock('关联记录 · '+links.length,links)}${controls?block('操作与审核',controls):''}`);
  if(scroll&&this.$('.shell').clientWidth<880)panel.scrollIntoView({behavior:'smooth',block:'nearest'});
};
