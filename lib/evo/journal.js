Desk.prototype.journal=async function(){
  const {day='',topic='',page=0}=this.filter;
  if(this.filter.revDay){
    const {versions,total,page:current,day:d}=await this.req('diary-history',{day:this.filter.revDay,page:this.filter.revPage||0});
    return card(d+' · 日记版本',btn('返回日记','diary-history',{})+
      versions.map(v=>`<article class="edition"><div class="row">${badge('第 '+v.version+' 版')}${badge(v.state,!v.summary)}<small>${h(date(v.at))} · ${h(v.author)}</small></div>
        ${v.summary?'<h2>'+h(v.summary)+'</h2><p>'+h(v.note)+'</p>':'<small>来源已变更或撤回，正文与补记不再显示。</small>'}</article>`).join('')+
      (current?btn('较新版本','diary-history',{day:d,page:current-1}):'')+((current+1)*12<total?btn('更早版本','diary-history',{day:d,page:current+1}):''));
  }
  const data=await this.req('diary',{day,topic,page}),cfg=data.settings;
  const filter=`<form data-op="diary-filter" class="actions">
    <label>日期<input type="date" name="day" value="${h(day)}"></label>
    <label>主题<input name="topic" maxlength="100" value="${h(topic)}" placeholder="查找事件或补记"></label>
    ${submit('筛选')}${btn('全部日期','page','diary')}</form>`;
  const settings=this.edit?block('整理设置',form('diary-config',`
    <label><input type="checkbox" name="enabled" ${cfg.enabled?'checked':''}> 启用本空间日记</label>
    <label><input type="checkbox" name="auto" ${cfg.auto?'checked':''}> 空闲五分钟后自动整理</label>
    <label>24 小时调用上限<input type="number" name="daily" min="1" max="5" value="${cfg.daily}" required></label>
    <small>仅向本空间获准的提炼模型提供筛选后的原句。沿用自主成长总预算，前台恢复即暂停。</small>`,'保存日记设置')):'';
  const entries=data.days.map(d=>{
    const events=d.events?.map(e=>`<li><small>${h(date(e.at))} · ${h(STATUS_TEXT[e.status])}</small>
      <p>${h(e.body)}</p><details><summary>查看来源 · v${e.version}</summary>
      <p>${h(e.source)} · ${h(e.id)}</p>${btn('回查原文','diary-source',{day:d.day,id:e.id,version:e.version})}<blockquote></blockquote></details></li>`).join('');
    const schedule=this.edit&&data.model&&d.count&&d.state!=='已整理'?btn('整理当天','diary-schedule',{day:d.day}):'';
    const note=events&&this.edit?block('修订补记',form('diary-note',hiddenValue('day',d.day)+hiddenValue('version',d.version)+
      `<label>修订摘要<input name="summary" maxlength="450" value="${d.author==='用户修订'?h(d.summary):''}" placeholder="留空沿用模型摘录"></label><textarea name="note" maxlength="600" aria-label="我的补记" placeholder="补充当天情况，原始记忆保持不变">${h(d.note)}</textarea>`,'保存新版本')):'';
    return `<article class="day"><time datetime="${d.day}"><b>${d.day.slice(-2)}</b>${d.day.slice(0,7)}</time>
      <div class="stack"><div class="row">${badge(d.state,d.state!=='已整理')}<small>${d.count} 条依据${d.version?' · v'+d.version:''}</small>${schedule}${this.edit&&d.version?btn('版本历史','diary-history',{day:d.day}):''}</div>
      ${events?`<h2>${h(d.summary)}</h2>${d.note?'<p>我的补记 · '+h(d.note)+'</p>':''}
        <small>${h(d.author)} · ${h(d.model)} · 更新于 ${h(date(d.updated))}${d.remaining?' · 另有 '+d.remaining+' 条未覆盖':''}</small>
        <details><summary>重要事件 · ${d.events.length}</summary><ol>${events}</ol></details>${note}`:
        `<small>${d.state==='过期'?'依据有变，旧版已隐藏。':data.model?'等待本空间整理。':'尚无已绑定且可用的提炼模型。'}</small>`}</div></article>`;
  }).join('');
  const pager=(page?btn('较新','diary-page',{page:page-1}):'')+((page+1)*14<data.total?btn('更早','diary-page',{page:page+1}):'');
  return `<div class="journal"><div class="stack">${filter}${entries||empty(cfg.enabled?'没有匹配的经历':'日记已关闭','确认日期和来源，只有可核实的经历会出现在这里。')}<div class="actions">${pager}</div></div>
    <div class="stack">${card('本空间',`<p>${h(this.info.name)}</p><small>${h(data.zone)} · ${cfg.auto?'空闲整理':'手动整理'}</small>
      <p>${h(data.model||'暂无可用模型')}</p>${data.job?badge(data.job.day+' · '+data.job.state):''}`)}
      ${settings}</div></div>`;
};
