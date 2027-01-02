const outreachWindow=([a,b])=>`<div class="actions outreach-window">
  <input type="time" aria-label="允许开始" name="start" value="${h(a)}" required>至<input type="time" aria-label="允许结束" name="end" value="${h(b)}" required>
  <button type="button" class="slim" data-act="removeWindow" aria-label="移除此时段">移除</button></div>`;
function outreachValues(form){
  const data=new FormData(form),windowed=data.get('mode')==='window',ends=data.getAll('end');
  return {balanceGuard:data.has('balanceGuard'),topic:data.get('topic')||'conversation',mode:data.get('mode'),offPeak:windowed&&data.has('offPeak'),
    windows:windowed?data.getAll('start').map((a,i)=>[a,ends[i]]):[],
    days:data.getAll('days').map(Number),limit:Number(data.get('limit')),gap:Number(data.get('gap')),maxGap:Number(data.get('maxGap')),
    quiet:data.has('quiet'),from:form.elements.from.value,to:form.elements.to.value};
}
function outreachPreview(p){
  if(!p.days.length)return '请至少选择一天。';
  if(!p.offPeak&&p.mode==='window'&&!p.windows.length)return '请添加允许发话的时段，或选择仅限低峰。';
  if(p.windows.some(([a,b])=>!a||!b||a===b)||p.quiet&&(!p.from||!p.to||p.from===p.to))return '请填写不同的开始和结束时间。';
  if(!Number.isInteger(p.limit)||p.limit<1||p.limit>1440||!Number.isInteger(p.gap)||p.gap<1||p.gap>1440)return '请检查每日上限与最短间隔。';
  if(p.maxGap!==undefined&&(!Number.isInteger(p.maxGap)||p.maxGap<p.gap||p.maxGap>1440))return '请检查最长间隔，应大于或等于最短间隔，最多 1440 分钟。';
  const today=beijingTime(),minutes=allowedMinutes(p,today.hasPeak);
  const ranges=[];
  for(const m of minutes){
    const last=ranges.at(-1);
    if(last&&last[1]===m)last[1]++;
    else ranges.push([m,m+1]);
  }
  const bars=ranges.map(([a,b])=>`<i style="left:${a/14.4}%;width:${(b-a)/14.4}%"></i>`).join('');
  const label=today.holiday?'法定节假日':today.hasPeak?'工作日':'周末';
  const rangeText=ranges.map(([a,b])=>clockLabel(a)+'–'+clockLabel(b)).join('、');
  const selected=p.days.includes(today.weekday);
  const note=!allowedMinutes(p,false).length?'与免打扰完全重叠，请调整时段。':!selected?'今天未勾选，不发话。':rangeText||'今天没有符合条件的时段。';
  return `<div class="row"><strong>今日可用时段 · ${label}</strong><small>北京时间 · 每天最多 ${p.limit} 次</small></div>
    <div class="dayline" aria-hidden="true">${selected?bars:''}</div>
    <div class="row clock-scale" aria-hidden="true"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
    <div>${note}</div><small>色带是可用时段。时段内按间隔随机抽取，跨静默时段可能等得更久。</small>`;
}
Desk.prototype.updateOutreach=function(form){
  const prefs=form.querySelector('.time-prefs');
  if(prefs.disabled&&!prefs.querySelector('.outreach-window'))form.elements.offPeak.checked=true;
  prefs.disabled=form.elements.mode.value!=='window';
  form.querySelector('.quiet-prefs').disabled=!form.elements.quiet.checked;
  form.querySelector('output').innerHTML=outreachPreview(outreachValues(form));
};
Desk.prototype.updateRecipient=function(form){
  const key=form.elements.recipient.value,list=this.info.destinations||[];
  const dest=key==='auto'?list.find(x=>x.recent):list[Number(key)];
  const p=this.info.outreach,apply=form.querySelector('[value="enable"]');
  apply.disabled=!dest;
  apply.hidden=p.enabled&&key===form.elements.recipient.dataset.initial&&dest?.model===p.model&&dest?.provider===p.provider;
  form.querySelector('.recipient-info').textContent=dest
    ?'…'+dest.sessionId.slice(-8)+' · '+dest.provider+' / '+dest.model+' · 调用模型可能产生费用'
    :'暂无符合条件的对话，请先在本空间正常交流后刷新。';
  if(!p.enabled)this.savePreferences(form);
};
Desk.prototype.savePreferences=function(f,guardOnly=false){
  const current=()=>f.isConnected&&f.dataset.scope===JSON.stringify([this.library,this.space]);
  if(!current()||this.info.outreach.legacy)return;
  const status=f.querySelector('.autosave'),key=f.elements.recipient.value;
  const p=guardOnly?{balanceGuard:f.elements.balanceGuard.checked}:outreachValues(f);
  if(!guardOnly&&(!f.checkValidity()||!p.days.length||p.maxGap<p.gap||p.mode==='window'&&!p.offPeak&&!p.windows.length||
    p.windows.some(([a,b])=>a===b)||p.quiet&&p.from===p.to||!allowedMinutes(p,false).length)){
    status.textContent='尚未保存，请检查次数、间隔和时段';return;
  }
  if(!guardOnly&&!this.info.outreach.enabled&&key!=='missing')p.pin=key==='auto'?null:this.info.destinations[Number(key)].sessionId;
  status.textContent='正在保存…';
  const save=async()=>{
    if(!current()||f.dataset.stale)return;
    try{
      const next=await this.req('outreach',{...p,preferences:true,rev:Number(f.dataset.rev)});
      if(!current())return;
      f.dataset.rev=next.rev;this.info.outreach=next;
      status.textContent='规则已自动保存';
      const hint=this.$('.next-draw');
      if(hint&&!guardOnly)hint.textContent='计划已更新，下一轮调度重新抽取。';
    }catch(e){
      if(guardOnly&&f.elements.balanceGuard.checked===p.balanceGuard)f.elements.balanceGuard.checked=this.info.outreach.balanceGuard!==false;
      status.textContent='未保存 · '+e.message;
      this.notice(status.textContent,true);
    }
  };
  f.saving=f.saving?f.saving.then(save):save();
};
Desk.prototype.outreachPanel=function(){
  const {outreach:p,destinations:list=[]}=this.info;
  if(!p)return empty('主动发话','当前工作台仅可浏览。');
  const names='日一二三四五六',lib=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
  const windowed=p.mode==='window',pin=list.findIndex(x=>x.pinned);
  const fixed=!p.follow&&p.target,key=fixed?(pin<0?'missing':String(pin)):'auto';
  const dest=fixed?list[pin]:list.find(x=>x.recent);
  const options=list.map((d,i)=>opt(String(i),'固定 · '+(d.title||'对话')+' …'+d.sessionId.slice(-8)+' / '+d.model,key)).join('');
  return `<section class="outreach">
    <div class="row"><h2>${h(lib)} / ${h(this.info.name)} · 随机发话</h2>
    <div class="actions">${badge(p.enabled?'已开启':'已关闭')}${p.enabled?btn('立即关闭','muteOutreach'):''}</div></div>
    <small>${p.enabled?(p.follow?'自动跟随':'固定 …'+h(p.target))+' · '+h(p.model)+'　':''}今天已请求 ${p.used} 次${p.waiting?' · 等待你在原对话 …'+h(p.waitingTarget||p.target)+' 回复':''}${p.last?'　上次 '+h(p.last.day+' '+p.last.slot+' · '+p.last.result):''}</small>
    ${p.enabled?`<small class="next-draw">已保存计划 · ${p.nextSlot?'今日下次抽中 '+h(p.nextSlot)+'（北京时间）':'今天暂无后续抽取记录'}${p.waiting?'，回复原对话后才会继续':'，届时会再检查会话状态'}</small>`:''}
    ${p.request?`<small>最近请求 · ${h(p.request.day)} ${h(p.request.slot)} · ${h(p.request.result)}${p.request.core?' · '+h(p.request.core):''}${p.request.answeredAt?' · 原对话已回复':''}。生成完成不代表已送达或已读。</small>`:''}
    ${p.legacy?'<p class="note">旧版定点计划已暂停。星期、次数和免打扰设置已保留，请确认随机规则后重新启用。</p>':''}
    <form data-op="outreach" data-scope="${h(JSON.stringify([this.library,this.space]))}" data-rev="${p.rev}">
      <div class="outreach-line"><label for="recipient">发给谁</label><div class="recipient-pick">
        <select id="recipient" name="recipient" data-initial="${key}">${opt('auto','自动跟随最近活跃对话',key)}${key==='missing'?opt('missing','原固定对话不可用',key):''}${options}</select>
        <small class="recipient-info">${dest?'…'+h(dest.sessionId.slice(-8))+' · '+h(dest.provider)+' / '+h(dest.model)+' · 调用模型可能产生费用':'暂无符合条件的对话，请先在本空间正常交流后刷新。'}</small>
        <small>跟随范围限本空间已加载的普通对话。更换模型须确认。</small>
        <button type="submit" value="enable" class="primary" ${!dest?'disabled':''} ${p.enabled&&dest?.model===p.model&&dest?.provider===p.provider?'hidden':''}>${p.enabled?'确认切换对话或模型':'启用主动发话'}</button>
      </div></div>
      <div class="outreach-line balance-line">
        <label class="actions"><input type="checkbox" role="switch" name="balanceGuard" aria-describedby="balance-hint" ${p.balanceGuard!==false?'checked':''}>余额保护</label>
        <div id="balance-hint"><span>低于 1 元或查不到余额时跳过，达到 1 元后按原计划恢复。</span>
          <small>发话前核对 DeepSeek 内置账号的人民币余额，含赠送。其他渠道无法核实，开启保护时不会发送。</small></div>
      </div>
      <div class="outreach-line"><b>怎么开口</b><div>${selectBox('topic','话题来源',[['conversation','延续对话'],['goal','跟进长期目标'],['card','聊已核准主题卡']],p.topic||'conversation')}
        <small>沿用本空间已审核人格。后两项每次只参考一条当前有效的本地内容，24 小时内不再选同一条。没有合适话题或参考已关闭时跳过。</small></div></div>
      <div class="outreach-modes">
        <label><input type="radio" name="mode" value="window" ${windowed?'checked':''}><span><b>时段内随机</b><small>按低峰或自选范围抽取</small></span></label>
        <label><input type="radio" name="mode" value="anytime" ${windowed?'':'checked'}><span><b>全天随机</b><small>含高峰，遵守免打扰</small></span></label>
      </div>
      <fieldset class="time-prefs" ${windowed?'':'disabled'}>
        <div class="row"><label class="actions"><input name="offPeak" type="checkbox" ${p.offPeak?'checked':''}>仅限 DeepSeek 低峰</label>${btn('＋ 添加时段','addWindow',{},'slim')}</div>
        <small>周一至周五避开 09:00–12:00、14:00–18:00。周末及法定节假日全天低峰。添加时段后取交集，跨夜按实际日期判断。</small>
        <div class="window-list">${p.windows.map(outreachWindow).join('')}</div>
      </fieldset>
      <output aria-live="polite">${outreachPreview(p)}</output>
      <div class="outreach-line"><b>重复日期</b><div class="actions outreach-days">${[1,2,3,4,5,6,0].map(i=>`<label class="weekday"><input type="checkbox" name="days" value="${i}" ${p.days.includes(i)?'checked':''}><span>周${names[i]}</span></label>`).join('')}</div></div>
      <div class="outreach-line"><label for="daily-limit">每天最多</label><div class="actions"><input id="daily-limit" type="number" name="limit" min="1" max="1440" value="${p.limit}" required>次　<label for="min-gap">随机间隔</label><input id="min-gap" type="number" name="gap" min="1" max="1440" aria-label="最短间隔" value="${p.gap}" required>至<input type="number" name="maxGap" min="1" max="1440" aria-label="最长间隔" value="${p.maxGap??Math.min(1440,Math.max(90,p.gap*2))}" required>分钟</div></div>
      <div class="outreach-line"><label class="actions"><input type="checkbox" name="quiet" ${p.quiet?'checked':''}>免打扰</label><fieldset class="actions quiet-prefs" ${p.quiet?'':'disabled'}><input type="time" aria-label="免打扰开始" name="from" value="${h(p.from)}" required>至<input type="time" aria-label="免打扰结束" name="to" value="${h(p.to)}" required><small>支持跨午夜</small></fieldset></div>
      <small>仅在桌面运行时尝试。会话忙碌或尚未回复时跳过，不补发。每日最多 1440 次，实际次数受时段与间隔限制。</small>
      <div class="form-error" role="alert" hidden></div>
      ${p.legacy?submit('确认并保存新规则'):'<small role="status" class="autosave">普通参数修改后自动保存。'+(!p.maxGap?'旧计划仍按时段抽取，修改规则后采用随机间隔。':'')+'</small>'}
    </form></section>`;
};

const planNames={focus:'优化主题卡摘录顺序',resolve:'采信这条资料主张',confirm:'确认待核记忆',correct:'更正正文',classify:'调整分区',protect:'设为保护',archive:'归档',core:'变更人格核心',tune:'调整排序权重'};
const attentionKeys=['preferences','goals','context','cards'];
const attentionMeta={
  preferences:{
    title:'偏好参考（习惯、格式、风格）',
    label:'允许助手在相关任务中参考本空间的偏好记录',
    desc:'暂停后，助手不会再把偏好记录作为这一类参考。记录仍保留，可以手动查找；但不承诺其他来源（如已审核人格、文档或当前提问）永不提及相似内容。'
  },
  goals:{
    title:'长期目标参考（独立控制）',
    label:'允许助手在相关任务中参考本空间的长期目标',
    desc:'独立于下方「相关记忆参考」开关：即使暂停相关记忆，开启此项时相关任务仍可参考活跃目标。目标仅作参考，不会创建定时任务或自动执行。'
  },
  context:{
    title:'相关记忆参考（经历、事实、经验等总开关）',
    label:'允许助手按任务相关性自动带入本空间历史记忆',
    desc:'暂停后，本空间的经历、事实、偏好与主题卡都不会自动进入对话参考（长期目标独立控制）。所有记录均保留，可随时手动查找；偏好与主题卡的已保存勾选会保留。'
  },
  cards:{
    title:'主题卡参考（由多条有效记忆提炼的汇总卡片）',
    label:'允许助手在相关任务中参考本空间的主题卡汇总',
    desc:'依赖上方「相关记忆参考」同时开启；暂停后主题卡与原记忆均保留，可随时恢复。'
  }
};
const sameAttention=(a,b)=>!!a&&!!b&&attentionKeys.every(k=>!!a[k]===!!b[k]);
const attentionEffective=(att,k)=>{
  if(!att[k])return {text:'已暂停',warn:true,inactiveByContext:false};
  if((k==='preferences'||k==='cards')&&!att.context)return {text:'已保留勾选 · 因相关记忆参考关闭暂不参与',warn:true,inactiveByContext:true};
  return {text:'启用中',warn:false,inactiveByContext:false};
};
const describeAttentionDiff=(before,after)=>{
  if(!before||!after)return [];
  const lines=[];
  for(const k of attentionKeys){
    if(!!before[k]===!!after[k])continue;
    const name=attentionMeta[k].title.split('（')[0];
    let note='';
    if(k==='preferences'&&!after[k])note='（暂停后不再作为偏好类参考；记录仍保留，可手动查找）';
    else if(k==='preferences'&&after[k]&&!after.context)note='（已恢复勾选，但当前因相关记忆参考关闭暂不参与）';
    else if(k==='context'&&!after[k])note='（经历、事实、偏好与主题卡暂不自动进入参考；长期目标不受影响，原勾选已保留）';
    else if(k==='goals')note=after[k]?'（相关任务可参考活跃目标；不创建定时任务）':'（暂停后活跃目标不自动进入参考，记录保留）';
    lines.push(`${name}：${before[k]?'启用':'暂停'} → ${after[k]?'启用':'暂停'}${note}`);
  }
  return lines;
};
const describeAttentionState=(att)=>attentionKeys.map(k=>{
  const name=attentionMeta[k].title.split('（')[0];
  const st=attentionEffective(att,k);
  return `${name}（${st.text}）`;
}).join('、');
Desk.prototype.syncAttentionForm=function(f){
  if(!f||!this.info?.attention)return;
  const saved=this.info.attention;
  const draft={
    preferences:!!f.elements.preferences?.checked,
    goals:!!f.elements.goals?.checked,
    context:!!f.elements.context?.checked,
    cards:!!f.elements.cards?.checked
  };
  for(const k of attentionKeys){
    const row=f.querySelector(`[data-att-row="${k}"]`);
    if(!row)continue;
    const st=attentionEffective(draft,k);
    const dirty=!!draft[k]!==!!saved[k];
    row.classList.toggle('is-dirty',dirty);
    row.classList.toggle('is-muted',st.inactiveByContext);
    const badgeEl=row.querySelector('[data-att-state]');
    if(badgeEl){
      badgeEl.textContent=st.text+(dirty?' · 未保存':'');
      badgeEl.className='badge'+(st.warn||dirty?' warn':'');
    }
  }
  const diffLines=describeAttentionDiff(saved,draft);
  const dirty=diffLines.length>0;
  const statusEl=f.parentElement?.querySelector('#attention-status');
  if(statusEl){
    statusEl.textContent=f.dataset?.stale?'设置已变化，请核对':dirty?'有未保存修改（尚未写入服务端）':'已与服务端一致';
    statusEl.className='badge'+(dirty||f.dataset?.stale?' warn':'');
  }
  const previewEl=f.querySelector('#attention-diff');
  if(previewEl){
    const libName=this.catalog?.entries?.find(e=>e.id===this.library)?.name||this.library;
    if(dirty){
      const preserved=(!draft.context&&(draft.preferences||draft.cards))
        ?`<p class="muted">注：${[draft.preferences?'偏好参考':'',draft.cards?'主题卡参考':''].filter(Boolean).join('与')}的已勾选状态会保留，但在「相关记忆参考」关闭期间暂不参与自动参考。</p>`:'';
      previewEl.innerHTML=`<div class="probe-verdict warn"><b>即将保存的改动（影响范围：仅 ${h(libName)} / ${h(this.info.name)}）</b>${diffLines.map(x=>`<div>• ${h(x)}</div>`).join('')}${preserved}</div>`;
      previewEl.hidden=false;
    }else{
      previewEl.innerHTML='';previewEl.hidden=true;
    }
  }
  const saveBtn=f.querySelector('button[type="submit"], button.primary');
  if(saveBtn){
    saveBtn.disabled=!dirty||!!f.dataset?.stale;
    if(this.info.rev?.attention)saveBtn.hidden=!dirty;
  }
  const resetBtn=f.querySelector('[data-act="resetAttentionDraft"]');
  if(resetBtn)resetBtn.hidden=!dirty;
};
Desk.prototype.stopBrainCanvas=function(){
  if(this._brainRaf&&typeof cancelAnimationFrame==='function'){cancelAnimationFrame(this._brainRaf);this._brainRaf=0;}
};
Desk.prototype.startBrainCanvas=function(){
  this.stopBrainCanvas();
  const c=this.$('#brain-canvas');if(!c||typeof c.getContext!=='function')return;
  const ctx=c.getContext('2d');if(!ctx)return;
  const dpr=Math.min((typeof window!=='undefined'&&window.devicePixelRatio)||1,2);
  const w=Math.max(320,c.clientWidth||640),hgt=320;
  c.width=w*dpr;c.height=hgt*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);
  const simple=normalizeTheme(this.theme)==='simple'||!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let t=0;
  const readLiveAtt=()=>{
    const f=this.$('form[data-op="attention"]');
    if(f&&f.elements?.context)return {
      context:!!f.elements.context.checked,goals:!!f.elements.goals?.checked,
      cards:!!f.elements.cards?.checked,preferences:!!f.elements.preferences?.checked
    };
    return this.info?.attention||{context:true,goals:true,cards:true,preferences:true};
  };
  const glow=(x,y,r,col,a=1)=>{
    ctx.save();ctx.globalAlpha=a;
    if(!simple){
      const g=ctx.createRadialGradient(x,y,0,x,y,r*3.2);
      g.addColorStop(0,col);g.addColorStop(.42,col+'55');g.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r*3.2,0,Math.PI*2);ctx.fill();
    }
    ctx.fillStyle=col;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();ctx.restore();
  };
  const drawFrame=()=>{
    if(this.page!=='brain'||!c.isConnected){this.stopBrainCanvas();return}
    if(!simple)t+=0.016;
    ctx.clearRect(0,0,w,hgt);
    const v=this._brainVisualData||{coreCount:0,pendingCore:0,coreHeld:false,coreCap:3584,prefStored:0,goalActive:0,cardActive:0,insights:[],activeJobs:[]};
    const att=readLiveAtt();
    const coreOk=v.coreCount>0&&!v.coreHeld;
    const chanOn=k=>k==='goals'?!!att.goals:(!!att.context&&!!att[k]);
    const pal={
      text:simple?'#0f172a':'#e8eef8',muted:simple?'#475569':'#94a8c8',
      gold:simple?'#b45309':'#f6d365',ice:simple?'#0284c7':'#7dd3fc',
      violet:simple?'#6d28d9':'#a78bfa',amber:simple?'#d97706':'#f59e0b',dim:simple?'#cbd5e1':'#334155'
    };
    const font='600 12px "Microsoft YaHei UI","PingFang SC",sans-serif';
    const subFont='400 10.5px "Microsoft YaHei UI","PingFang SC",sans-serif';
    if((this.brainMode||'strata')==='strata'){
      // Scheme C: Whale-Fall Layered Strata (Default)
      const pad=14,h1=hgt*.24,h2=hgt*.42,h3=hgt*.26;
      const y1=8,y2=y1+h1+7,y3=y2+h2+7;
      const bands=[
        {y:y1,h:h1,title:'表层 · 当前对话指令（最高优先级，不被旧记忆覆盖）',col:pal.ice,bg:'rgba(125,211,252,.07)'},
        {y:y2,h:h2,title:'中层 · 浮升记忆洋流与当前关注（目标 / 主题卡 / 偏好 / 真实洞察）',col:pal.violet,bg:'rgba(167,139,250,.06)'},
        {y:y3,h:h3,title:`深层 · 鲸落基岩 @core（已审核 ${v.coreCount} 条 · 预算上限 ${v.coreCap} B）`,col:coreOk?pal.gold:pal.amber,bg:coreOk?'rgba(246,211,101,.08)':'rgba(245,158,11,.08)'}
      ];
      for(const b of bands){
        ctx.save();
        if(!simple){
          // 沿洋流向下渐隐，让三层共用一片画布。
          const fade=ctx.createLinearGradient(0,b.y+b.h*.38,0,b.y+b.h);
          fade.addColorStop(0,b.bg);fade.addColorStop(1,'transparent');
          for(let i=0;i<3;i++){
            ctx.beginPath();
            for(let x=0;x<=w+12;x+=12){
              const p=x/w*Math.PI*2;
              const wy=b.y+b.h*(.44+i*.045+.08*Math.sin(p*1.4+t*.7+b.y+i*.55)+.04*Math.cos(p*2.2-t*.54+i));
              if(x===0)ctx.moveTo(x,wy);else ctx.lineTo(x,wy);
            }
            ctx.strokeStyle=b.col+(i===0?'65':'2b');ctx.stroke();
            ctx.lineTo(w,b.y+b.h);ctx.lineTo(0,b.y+b.h);ctx.fillStyle=fade;ctx.fill();
          }
        }
        ctx.fillStyle=b.col;ctx.font='600 11px "Microsoft YaHei UI","PingFang SC",sans-serif';ctx.textAlign='left';
        ctx.fillText(b.title,pad,b.y+18,w-pad*2);ctx.restore();
      }
      if(!simple){
        for(let i=0;i<14;i++){
          const rx=pad+30+((i*71)%Math.max(80,w-pad*2-60));
          const isCore=i%3===0;
          if(isCore?!coreOk:!att.context)continue;
          const p=(t*(.22+(i%4)*.05)+i*.19)%1;
          const sy=isCore?(y3+h3*.6):(y2+h2*.78),ey=y1+h1*.52;
          glow(rx+Math.sin(p*7+i)*7,sy-p*(sy-ey),isCore?2.5:2,isCore?pal.gold:pal.ice,Math.sin(p*Math.PI)*.85);
        }
      }
      ctx.save();ctx.fillStyle=pal.text;ctx.font=font;ctx.textAlign='center';
      ctx.fillText('✦ 当前对话指令：始终主导本轮回答方向',w*.5,y1+h1*.8,w-pad*2);ctx.restore();

      const hasIns=v.insights.length>0||v.activeJobs.length>0;
      const midNodes=[
        {label:'长期目标',sub:`${v.goalActive} 条`,col:pal.gold,act:chanOn('goals'),fx:hasIns?.18:.23},
        {label:'主题星卡',sub:`${v.cardActive} 张`,col:pal.violet,act:chanOn('cards'),fx:hasIns?.40:.50},
        {label:'风格偏好',sub:`${v.prefStored} 条`,col:pal.ice,act:chanOn('preferences'),fx:hasIns?.62:.77},
        ...(hasIns?[{label:'当前洞察',sub:v.insights.length?`${v.insights.length} 项关注`:`${v.activeJobs.length} 项试验`,col:pal.amber,act:true,fx:.84}]:[])
      ];
      midNodes.forEach((m,i)=>{
        const nx=pad+(w-pad*2)*m.fx;
        const ny=y2+h2*(m.act?.56:.73)+(simple?0:Math.sin(t*1.8+i*2)*(m.act?5:1.5));
        if(m.act&&!simple)glow(nx,ny,13,m.col,.25);
        ctx.save();ctx.fillStyle=simple?'#fff':'rgba(8,14,30,.9)';ctx.strokeStyle=m.act?m.col:pal.dim;ctx.lineWidth=m.act?2:1.2;
        if(!m.act)ctx.setLineDash([4,4]);
        ctx.beginPath();ctx.arc(nx,ny,27,0,Math.PI*2);ctx.fill();ctx.stroke();ctx.setLineDash([]);
        ctx.fillStyle=pal.text;ctx.font=font;ctx.textAlign='center';ctx.fillText(m.label,nx,ny-2);
        ctx.fillStyle=m.act?m.col:pal.muted;ctx.font=subFont;ctx.fillText(m.act?`▲ ${m.sub}`:'▼ 静默',nx,ny+12);ctx.restore();
      });

      const botX=w*.5,botY=y3+h3*.74;
      ctx.save();if(coreOk&&!simple)glow(botX,botY,16,pal.gold,.24);
      ctx.fillStyle=coreOk?pal.gold:pal.amber;ctx.font=font;ctx.textAlign='center';
      const coreMsg=v.coreHeld?'⚠ 已审核核心超独立预算（整段暂缓未裁剪）':coreOk?`✦ 人格基岩 @core 已审核常驻（${v.coreCount} 条）`:v.pendingCore?`⚠ 有 ${v.pendingCore} 条待审核人格提案尚未生效`:'○ 本空间尚无已审核人格核心';
      ctx.fillText(coreMsg,botX,botY+4,w-pad*2);ctx.restore();
    }else{
      // Scheme B: Synaptic Neural Web
      const sx=w*.16,mx=w*.53,tx=w*.84,gateY1=hgt*.34,gateY2=hgt*.66,outY=hgt*.5;
      const srcs=[
        {label:`人格核心 (${v.coreCount})`,y:hgt*.18,col:coreOk?pal.gold:pal.amber,act:coreOk,blocked:!coreOk},
        {label:`长期目标 (${v.goalActive})`,y:hgt*.40,col:pal.gold,act:chanOn('goals'),blocked:false},
        {label:`主题卡 (${v.cardActive})`,y:hgt*.62,col:pal.violet,act:chanOn('cards'),blocked:false},
        {label:`风格偏好 (${v.prefStored})`,y:hgt*.84,col:pal.ice,act:chanOn('preferences'),blocked:false}
      ];
      const flow=(x0,y0,cx,cy,x1,y1,col,act,blk)=>{
        if(simple||(!act&&!blk))return;
        const maxU=blk?.52:1;
        for(let i=0;i<3;i++){
          const raw=(t*.46+i/3)%1,u=raw*maxU,inv=1-u;
          glow(inv*inv*x0+2*inv*u*cx+u*u*x1,inv*inv*y0+2*inv*u*cy+u*u*y1,2.5,blk?pal.amber:col,blk?(1-raw):.9);
        }
      };
      for(const s of srcs){
        const midY=s.y<hgt*.5?gateY1:gateY2;
        const c1x=(sx+mx)*.5,c1y=(s.y+midY)*.5+(simple?0:Math.sin(t*1.4+s.y)*8);
        const c2x=(mx+tx)*.5,c2y=(midY+outY)*.5-(simple?0:Math.cos(t*1.2+midY)*9);
        ctx.save();ctx.strokeStyle=s.act?s.col:(s.blocked?pal.amber:pal.dim);ctx.globalAlpha=s.act?.55:.24;ctx.lineWidth=s.act?2.2:1.1;
        if(!s.act)ctx.setLineDash([4,5]);
        ctx.beginPath();ctx.moveTo(sx,s.y);ctx.quadraticCurveTo(c1x,c1y,mx,midY);ctx.stroke();ctx.restore();
        ctx.save();ctx.strokeStyle=s.act?s.col:pal.dim;ctx.globalAlpha=s.act?.46:.14;ctx.lineWidth=s.act?2:1;
        ctx.beginPath();ctx.moveTo(mx,midY);ctx.quadraticCurveTo(c2x,c2y,tx,outY);ctx.stroke();ctx.restore();
        flow(sx,s.y,c1x,c1y,mx,midY,s.col,s.act,s.blocked);
        if(s.act)flow(mx,midY,c2x,c2y,tx,outY,s.col,true,false);
        if(s.act&&!simple)glow(sx,s.y,9,s.col,.26);
        ctx.save();ctx.fillStyle=simple?'#fff':'rgba(8,14,30,.92)';ctx.strokeStyle=s.act?s.col:(s.blocked?pal.amber:pal.dim);ctx.lineWidth=2;
        ctx.beginPath();ctx.arc(sx,s.y,18,0,Math.PI*2);ctx.fill();ctx.stroke();
        ctx.fillStyle=pal.text;ctx.font=font;ctx.textAlign='left';ctx.fillText(s.label,sx+24,s.y-1);
        ctx.fillStyle=s.act?s.col:(s.blocked?pal.amber:pal.muted);ctx.font=subFont;ctx.fillText(s.act?'突触放电中':s.blocked?'未核准/暂缓':'静息',sx+24,s.y+12);ctx.restore();
      }
      const gates=[
        {x:mx,y:gateY1,title:'审核突触门',sub:coreOk?'核心放行':'待核/暂缓',ok:coreOk},
        {x:mx,y:gateY2,title:'总开关闸门',sub:att.context?'通路开启':'总开关暂停',ok:!!att.context}
      ];
      for(const g of gates){
        const col=g.ok?pal.ice:pal.amber;
        if(!simple)glow(g.x,g.y,9,col,.24);
        ctx.save();ctx.fillStyle=simple?'#fff':'rgba(8,14,30,.94)';ctx.strokeStyle=col;ctx.lineWidth=1.8;
        ctx.beginPath();ctx.arc(g.x,g.y,22,0,Math.PI*2);ctx.fill();ctx.stroke();
        ctx.fillStyle=pal.text;ctx.font='600 10.5px "Microsoft YaHei UI","PingFang SC",sans-serif';ctx.textAlign='center';ctx.fillText(g.title,g.x,g.y-2);
        ctx.fillStyle=col;ctx.font=subFont;ctx.fillText(g.sub,g.x,g.y+11);ctx.restore();
      }
      const actCnt=(coreOk?1:0)+['goals','cards','preferences'].filter(chanOn).length;
      if(!simple)glow(tx,outY,20,actCnt?pal.ice:pal.dim,.34);
      ctx.save();ctx.fillStyle=simple?'#fff':'rgba(7,13,28,.94)';ctx.strokeStyle=actCnt?pal.ice:pal.dim;ctx.lineWidth=2.5;
      ctx.beginPath();ctx.arc(tx,outY,36,0,Math.PI*2);ctx.fill();ctx.stroke();
      ctx.fillStyle=pal.text;ctx.font=font;ctx.textAlign='center';ctx.fillText('本轮对话核',tx,outY-3);
      ctx.fillStyle=pal.ice;ctx.font=subFont;ctx.fillText(`汇聚 ${actCnt} 路信号`,tx,outY+12);ctx.restore();
    }
    if(!simple&&typeof requestAnimationFrame==='function')this._brainRaf=requestAnimationFrame(drawFrame);
  };
  drawFrame();
};
Desk.prototype.brainPanel=async function(libName){
  const [personaData,reviewData]=await Promise.all([this.req('soul-versions'),this.req('review')]);
  let growthData=null;
  try{growthData=await this.req('growth')}catch(e){if(e?.authExpired)throw e}
  const att=this.info.attention||{context:true,goals:true,cards:true,preferences:true};
  const cnt=(kind,fn=()=>true)=>this.info.counts.filter(x=>x.kind===kind&&fn(x)).reduce((n,x)=>n+x.n,0);
  const prefStored=cnt('preference',x=>['active','fixed','deep'].includes(x.status));
  const goalActive=cnt('goal',x=>x.status==='active');
  const goalOther=cnt('goal',x=>['fixed','pending'].includes(x.status));
  const cardActive=cnt('card',x=>['active','fixed'].includes(x.status));
  const cardPending=cnt('card',x=>x.status==='pending');
  const brainStored=cnt('goal',x=>!['archived','superseded'].includes(x.status))+cnt('card',x=>!['archived','superseded'].includes(x.status))+cnt('core',x=>!['archived','superseded'].includes(x.status));
  const pendingCorePlans=(reviewData.plans||[]).filter(p=>p.kind==='core'&&p.state==='pending');
  const recentReceipts=reviewData.receipts||[];
  const recentTurns=renderTurnReceipts(reviewData.turns);
  const insights=Array.isArray(growthData?.insights)?growthData.insights:[];
  const activeJobs=(growthData?.jobs||[]).filter(j=>['shadow','limited','graduated'].includes(j.state));
  this._brainVisualData={
    coreCount:personaData.cores.length,pendingCore:pendingCorePlans.length,
    coreHeld:!!this.info.coreHeld,coreCap:this.info.cfg?.resources?.coreBytes??3584,
    prefStored,goalActive,cardActive,insights:insights.slice(0,3),activeJobs:activeJobs.slice(0,3)
  };
  const snap=this.lastAttentionChange;
  const canRestore=this.edit&&snap&&snap.library===this.library&&snap.space===this.space&&sameAttention(att,snap.after)&&(!snap.rev||snap.rev===this.info.rev?.attention);
  const isAllEmpty=!personaData.cores.length&&!pendingCorePlans.length&&brainStored===0;

  const bMode=this.brainMode||'strata';
  const focusSummary=insights.length
    ?`<b>当前关注：</b>${h(prose(insights[0].title,80))}${insights[0].next?' · 下一步：'+h(prose(insights[0].next,80)):''}`
    :activeJobs.length
    ?`<b>策略验证中：</b>${h(prose(activeJobs[0].goal,80))}（${h(phase[activeJobs[0].state]||activeJobs[0].state)}）`
    :'暂无待处理洞察';
  const stageCard=`<section class="brain-stage-card"><div class="row">
    <div class="subtabs">
      <button type="button" class="subtab-btn${bMode==='strata'?' active':''}" data-act="brainMode" data-json="&quot;strata&quot;">🌊 鲸落意识洋流（默认）</button>
      <button type="button" class="subtab-btn${bMode==='synapse'?' active':''}" data-act="brainMode" data-json="&quot;synapse&quot;">⚡ 神经突触脉冲</button>
    </div>
  </div>
  <div class="brain-canvas-box"><canvas id="brain-canvas"></canvas></div>
  <div class="row"><small>${focusSummary}</small></div></section>`;

  const overview=`<section class="brain-counts">
    <div class="metrics">
      <div class="metric"><small>已审核人格（待审 ${pendingCorePlans.length}）</small><b>${personaData.cores.length} 条</b></div>
      <div class="metric"><small>偏好参考（已记录 ${prefStored} 条）</small><b>${att.preferences&&att.context?'启用中':!att.preferences?'已暂停':'随总开关暂休'}</b></div>
      <div class="metric"><small>长期目标（活跃状态 ${goalActive}${goalOther?' · 其他 '+goalOther:''}）</small><b>${att.goals?'参考开启':'参考暂停'}</b></div>
      <div class="metric"><small>主题卡（活跃状态 ${cardActive}${cardPending?' · 待核 '+cardPending:''}）</small><b>${att.cards&&att.context?'参考开启':!att.cards?'已暂停':'随总开关暂休'}</b></div>
    </div>
    ${isAllEmpty?'<small>还没有人格、目标或主题卡。</small>':''}</section>`;

  const toggleRows=attentionKeys.map(k=>{
    const meta=attentionMeta[k],st=attentionEffective(att,k);
    const extra=k==='preferences'?`<div class="actions"><small>只想改某一条偏好（而非暂停全部）？</small>${btn('去记忆库筛选偏好','gotoPrefs',{},'slim')}</div>`:'';
    if(this.edit){
      return `<div class="toggle-row${st.inactiveByContext?' is-muted':''}" data-att-row="${k}"><div class="toggle-head"><label class="toggle-check"><input type="checkbox" name="${k}" ${att[k]?'checked':''}><span title="${h(meta.title)}">${h(meta.title.split('（')[0])}</span></label><span class="badge${st.warn?' warn':''}" data-att-state>${h(st.text)}</span></div><details class="toggle-desc"><summary>影响范围</summary>${h(meta.desc)}${extra}</details></div>`;
    }
    return `<div class="toggle-row${st.inactiveByContext?' is-muted':''}"><div class="toggle-head"><b>${h(meta.title)}</b>${badge(st.text,st.warn)}</div><div class="toggle-desc">${h(meta.desc)}</div>${extra}</div>`;
  }).join('');

  const restoreBar=canRestore?`<div class="probe-verdict muted-box"><div class="row"><b>可恢复上一组设置（仅 ${h(libName)} / ${h(this.info.name)}）</b>${btn('恢复上一组设置','restoreAttention',{},'slim primary')}</div><small>恢复前会先重新向服务端核对当前值；若设置已被另行修改，将重新读取而不覆盖他人改动。</small></div>`:'';

  const attentionCard=card('','<div id="brain-attention" class="stack"><div class="row"><h2>对话参考范围与偏好控制</h2>'+
    (this.edit?'<span id="attention-status" class="badge">已与服务端一致</span>':badge('只读查看',true))+
    '</div><p class="muted">以下开关仅影响 <b>'+h(libName)+' / '+h(this.info.name)+'</b>。'+(this.edit&&this.info.rev?.attention?'切换即保存，可恢复上一次设置。':'')+'暂停某类参考不会删除原记录，随时可在记忆库手动查找。</p>'+
    (this.edit
      ?`<form class="stack" data-op="attention"><div class="toggle-list">${toggleRows}</div><div id="attention-diff" hidden></div><div class="form-error" role="alert" hidden></div><div class="actions"><button type="submit" class="primary" disabled>保存以上改动</button>${btn('放弃未保存改动','resetAttentionDraft',{},'slim')}</div></form>${restoreBar}`
      :`<div class="toggle-list">${toggleRows}</div><div class="note">当前为只读模式，仅展示服务端已生效的设置与影响。</div>`)+
    '</div>');

  const coreItems=personaData.cores.length
    ?personaData.cores.map(c=>{
      return `<div class="item"><div class="row"><b>人格核心</b><div class="actions">${badge('v'+c.version)}${badge('人工审核 · 已批准')}</div></div><div class="actions">${detailButton(c.id,'查看详情'+(this.edit?' / 修订':''))}</div></div>`;
    }).join('')
    :`<div class="probe-verdict muted-box"><b>本空间尚无已审核人格</b><p class="muted">可从有效记忆的详情中设为人格核心。AI 建议仍需人工审核。</p></div>`;
  const legacy=this.edit&&!!this.info.legacyCore;

  const pendingCoresHtml=pendingCorePlans.length
    ?`<div class="probe-verdict warn"><div class="row"><b>待审核人格提案（${pendingCorePlans.length} 条 · 尚未生效）</b>${btn('前往「自主进化」审核','page','reflection','slim primary')}</div>${pendingCorePlans.slice(0,5).map(p=>`<div class="muted">• 建议：${h(prose(p.preview?.after||p.text||'',100))}（${date(p.created)}）</div>`).join('')}</div>`
    :'';

  const versionBlock=(personaData.versions?.length)
    ?block(`已审核人格版本历史（最近 ${personaData.versions.length} 条，最多显示 30 条）`,personaData.versions.map(v=>`<div class="item"><div class="row"><b>v${v.version}</b><small>${date(v.ts)} · ${h(translate(v.reason||'已记录',v.reason||'已记录'))}</small></div>${v.body?`<p class="muted">${h(prose(v.body,160))}</p>`:''}</div>`).join(''))
    :'';

  const legacyCard=legacy
    ?`<div class="probe-verdict warn"><div class="row"><b>${h(libName)} / ${h(this.info.name)} 存在本库独立的未核准旧人格（@core）</b>${detailButton('@core','查看并核准旧人格')}</div><small>各物理库人格完全独立、互不同步；若你在另一库刚核准过人格，本库若有独立迁移的旧核仍需单独核准。</small></div>`
    :'';

  const personaCard=card('','<div id="brain-persona" class="stack"><div class="row"><h2>已审核人格与审核流程</h2><div class="actions">'+badge('已审核 '+personaData.cores.length+' 条')+badge('待审 '+pendingCorePlans.length+' 条',pendingCorePlans.length>0)+'</div></div>'+
    `<p class="muted">仅反映 <b>${h(libName)} / ${h(this.info.name)}</b> 的独立人格（只计本库人工审核批准的保护核心，与其他物理库完全隔离）。最近 25 条首轮快照记录中，有内容的共 ${recentReceipts.length} 条；<b>没有对应交付回执时不宣称本轮对话已加载或已采用该人格</b>。</p>`+
    recentTurns+legacyCard+coreItems+pendingCoresHtml+
    `<div class="actions">${this.edit?btn('从记忆库选有效依据发起人格提案','page','memory','slim'):btn('去记忆库查看来源依据','page','memory','slim')}${btn('查看完整审核队列','page','reflection','slim')}${btn('查看注入回执','page','recall','slim')}</div>`+
    versionBlock+'</div>');

  return stageCard+overview+`<div class="brain-grid">${attentionCard}<details class="brain-fold" ${legacy||pendingCorePlans.length?'open':''}><summary>人格 · 审核与版本记录</summary>${personaCard}</details></div>`;
};
const labels={used:'有效使用',wrong:'误召反馈',delivery:'上下文交付',result:'检索结果',miss:'无命中',conflict:'存在冲突',duplicate:'重复',floor:'触底',settled:'已结算',executed:'已执行',pending:'待核',done:'已完成',rejected:'已驳回',undone:'已撤销',created:'新增',indexed:'已索引',weak:'需核验',stale:'引用变动',degraded:'降级'};
const detailButton=(id,title=id)=>btn(title,'inspect',{id},'slim');
const jsonBlock=(title,x)=>`<details><summary>${h(title)}</summary>${dump(x)}</details>`;
const resKeys=['online','keep','timeout','context','reserve','coreBytes'];
const sameResources=(a,b)=>!!a&&!!b&&resKeys.every(k=>Number(a[k])===Number(b[k]));
const describeResDiff=(before,after)=>{
  if(!before||!after)return [];
  const lines=[];
  if(Number(before.online)!==Number(after.online))lines.push(`本机语义查询：${before.online?'开启':'关闭'} → ${after.online?'开启':'关闭'}`);
  if(Number(before.keep)!==Number(after.keep))lines.push(`模型保留秒数：${before.keep} 秒 → ${after.keep} 秒`);
  if(Number(before.timeout)!==Number(after.timeout))lines.push(`请求超时：${before.timeout} 毫秒 → ${after.timeout} 毫秒`);
  if(Number(before.context)!==Number(after.context))lines.push(`上下文窗口：${before.context} → ${after.context}`);
  if(Number(before.reserve)!==Number(after.reserve))lines.push(`系统与生成预留：${before.reserve} → ${after.reserve}`);
  if(after.coreBytes!=null&&before.coreBytes!==after.coreBytes)lines.push(`独立核心预算：${before.coreBytes} → ${after.coreBytes} 字节`);
  return lines;
};
const describeResState=(r)=>r?`语义查询 ${r.online?'已开启':'已关闭'} · 模型保留 ${r.keep} 秒 · 请求超时 ${r.timeout} 毫秒 · 上下文窗口 ${r.context} · 系统预留 ${r.reserve} · 独立核心预算 ${r.coreBytes} 字节`:'';
const renderDeliveryDiag=(events,receipts,info,libName,opts={})=>{
  const deliveries=(events||[]).filter(e=>e?.module==='injection'&&e?.type==='delivery');
  const scopeDesc=`${libName} / ${info.name}`;
  const explainDetails=block('查看回执与快照判断说明',`<small>回执列表（当前 ${receipts?.length||0} 条）仅取最近 25 次投递再筛「本地展示条目非空」的结果；本处另查本空间（<b>${h(scopeDesc)}</b>）最近 40 条系统事件中的快照投递记录，仅反映记录时刻的历史尝试，<b>不能代您认定为本轮对话</b>。</small>`+
    `<small>试查找到只表示检索命中，快照交付也不代表助手实际采用。新版首轮空投不占名额，预算恢复且有相关内容后，同一会话可补投一次。逐轮身份与当前线索单独判断，旧版占用的名额保持原状。</small>`);
  if(!deliveries.length){
    return `<div class="probe-verdict muted-box"><b>暂时无法判断</b><p class="muted">本空间（${h(scopeDesc)}）最近 40 条系统事件中未见快照投递记录，近期记录不足以判断。</p></div>${explainDetails}`;
  }
  const items=deliveries.slice(0,opts.compact?4:8).map(e=>{
    const plan=e.result?.plan;
    const warning=plan?.held?'<p class="probe-verdict warn">已审核身份超出独立核心预算或窗口余量，本轮整段暂缓，未截断。</p>':'';
    return warning+renderItem(e);
  }).join('');
  function renderItem(e){
    const r=e.result||{},p=r.plan||null,atStr=e.at?date(e.at):'时间未知';
    const kindTag=r.arrival===true?'首轮快照尝试':r.arrival===false?'后续投递尝试':'快照投递';
    const meterTxt=p?(p.estimated?'保守字节估算（不可直接等同真实 token）':p.measured>0?'含宿主实测计量':'预算计量'):'';
    const taskTxt=e.task?'任务 '+String(e.task).slice(0,8):'';
    if(r.bytes===0&&p&&p.free===0){
      return `<div class="delivery-item"><div class="row"><b>这次没有剩余空间，快照为空</b>${badge(kindTag,true)}</div>`+
        `<small>${h(atStr)} · ${h(scopeDesc)}（历史尝试，不代表一定是本轮对话）· ${h(meterTxt)}</small>`+
        `<p class="muted">请检查模型窗口与预留，或缩短上下文。新版可在同一会话补投，旧版已占名额时请用新会话核对。</p>`+
        `<div class="actions">${opts.hideSettingsLink?'':btn('检查窗口与预留','openResParams',{},'slim primary')}</div>`+
        block('查看预算明细',`<small>${taskTxt?h(taskTxt)+' · ':''}bytes=0 · 窗口 ${p.window} · 已计占用 ${p.used}（${h(meterTxt)}）· free=0 · tokens=${p.tokens}</small>`)
        +`</div>`;
    }
    if(r.bytes===0){
      const pInfo=p?`free=${p.free??'未知'} · tokens=${p.tokens??'未知'}（${h(meterTxt)}）`:'无预算明细';
      return `<div class="delivery-item"><div class="row"><b>本次快照为空</b>${badge(kindTag,true)}</div>`+
        `<small>${h(atStr)} · ${h(scopeDesc)}（历史尝试，不代表一定是本轮对话）</small>`+
        `<p class="muted">本次投递为空且未报告空间耗尽（free≠0），不能直接归因为没有剩余空间；可能受相关性、冷却期、注意力开关或预算规则影响。</p>`+
        block('查看明细',`<small>${taskTxt?h(taskTxt)+' · ':''}bytes=0 · 本地展示 0 条 · ${h(pInfo)}</small>`)+`</div>`;
    }
    if(r.bytes>0&&!(r.shown?.length)){
      return `<div class="delivery-item"><div class="row"><b>有投递内容，但未包含本空间展示项</b>${badge(kindTag)}</div>`+
        `<small>${h(atStr)} · ${h(scopeDesc)} · 已投递 ${r.bytes} 字节（例如仅含跨空间只读证据，因此不在本地回执中）</small></div>`;
    }
    return `<div class="delivery-item"><div class="row"><b>已交付快照（本地 ${r.shown?.length||0} 条）</b>${badge(r.bytes+' 字节')}</div>`+
      `<small>${h(atStr)} · ${h(scopeDesc)} · ${h(kindTag)}${meterTxt?' · '+h(meterTxt):''}</small>`+
      (p?block('查看预算明细',`<small>${taskTxt?h(taskTxt)+' · ':''}窗口 ${p.window} · 已计 ${p.used} · 剩余 ${p.free} · 预算 ${p.tokens}</small>`):'')+`</div>`;
  }
  return `<div class="stack">${items}${explainDetails}</div>`;
};
const renderConnResult=(cc)=>{
  if(!cc)return `<div class="probe-verdict muted-box"><b>尚未执行连接测试</b><p class="muted">进入或刷新设置页不会自动请求本机模型；未测或接口未返回驻留信息时，不宣称模型已热驻留。</p></div>`;
  if(cc.ok){
    return `<div class="probe-verdict ok"><b>本机服务连接成功（${h(date(cc.at))}）</b><p>返回维度：${cc.dimensions} 维 · 模型报告耗时：${Math.round(cc.ms)} ms${cc.tokens!=null?' · 测试词元：'+cc.tokens:''}</p><small>单次连接成功仅说明此刻本机服务可响应，不能证明上一条查询已用上语义，也不会自动打开语义开关或覆盖先前的查询记录。</small></div>`;
  }
  return `<div class="probe-verdict warn"><b>本机服务连接失败（${h(date(cc.at))}）</b><p>失败信息：${h(cc.error||'连接异常')}</p><small>排查建议：① 确认本机 Ollama 服务正在 11434 端口运行；② 核对 bge-m3:latest 版本摘要是否与固定配置一致；③ 若本机正在冷加载或内存偏紧，可稍候再手动重测，并检查下方模型保留秒数（keep）。未自动重试。</small></div>`;
};
const REVIEW_STATE_LABELS={
  pending:'待核',
  legacy:'历史审核 · 待追认',
  historical:'历史审核 · 待追认',
  ratify:'历史审核 · 待追认',
  approved:'已核准',
  ratified:'已追认',
  recheck:'待重新核准',
  active:'已核准',
  stale:'需重审（依据或内容已变）',
  invalid:'已失效',
  conflict:'存在冲突'
};
const REVIEW_ACTION_LABELS={
  confirm:'确认生效',
  ratify:'追认历史审核',
  'approve-card':'原地核准此卡'
};
const TRACE_STAGE_LABELS={
  approved:['已核准','ok'],
  eligible:['当前可参考','ok'],
  matched:['本轮命中','gold'],
  hit:['本轮命中','gold'],
  selected:['插件已选中，尚未核实请求','gold'],
  unverified:['请求未核实','warn'],
  injected:['实际装入','ok'],
  loaded:['实际装入','ok'],
  skipped:['未装入','warn'],
  dropped:['未装入','warn'],
  budget:['预算不足','warn'],
  excluded:['未入池','muted'],
  filtered:['已过滤','muted']
};
function renderTextDiffHtml(before='',after=''){
  const a=redact(String(before||'')),b=redact(String(after||''));
  if(a===b)return `<div class="diff-box"><small class="muted">正文无变化（仅更新状态或审核记录）</small><div class="body">${h(b||'（空）')}</div></div>`;
  let i=0;while(i<a.length&&i<b.length&&a[i]===b[i])i++;
  const prefix=a.slice(0,i);
  const aRest=a.slice(i),bRest=b.slice(i);
  return `<div class="diff-grid"><div class="diff-col diff-before"><small>改前（${a.length} 字）</small><div class="body">${h(prefix)}<mark class="diff-del">${h(aRest||'（无）')}</mark></div></div><div class="diff-col diff-after"><small>改后（${b.length} 字）</small><div class="body">${h(prefix)}<mark class="diff-add">${h(bRest||'（无）')}</mark></div></div></div>`;
}
function renderQuotaBarHtml(quota){
  if(!quota||typeof quota.limit!=='number')return '<div class="quota-bar"><small class="muted">当前接口未返回配额明细</small></div>';
  const used=Number(quota.used||0),limit=Number(quota.limit||0),rem=Math.max(0,limit-used);
  const pct=limit>0?Math.min(100,Math.round(used/limit*100)):0;
  const full=limit>0&&used>=limit;
  const nextTxt=quota.nextAt?`下次释放：${date(quota.nextAt)}`:'当前无滚动占用';
  return `<div class="quota-bar${full?' warn':''}" data-testid="quota-bar"><div class="row"><b>自动成长 · 滚动 24 小时</b>${badge(`已用 ${used} / 上限 ${limit}（剩 ${rem}）`,full)}</div><div class="meter-track"><div class="meter-fill${full?' warn':''}" style="width:${pct}%"></div></div><small>${h(nextTxt)} · 人工审核单独留痕，不消耗自动成长配额。</small></div>`;
}
function renderCardPreviewHtml(preview,{loading=false,error='',count=0}={}){
  if(!count)return `<div class="card-preview-empty"><small class="muted">在左侧点选 1–12 条本空间有效本地记忆，此处实时预览完整卡片正文、依据与带包装 UTF-8 字节预算。</small></div>`;
  if(loading)return `<div class="card-preview-empty"><small class="muted">正在计算主题卡完整预览与字节预算…</small></div>`;
  if(error)return `<div class="probe-verdict warn"><b>实时预览暂不可用</b><p class="muted">${h(error)}</p></div>`;
  if(!preview)return `<div class="card-preview-empty"><small class="muted">等待预览结果…</small></div>`;
  const bytes=Number(preview.bytes??0),limit=Number(preview.limit??0);
  const pct=limit>0?Math.min(100,Math.round(bytes/limit*100)):0;
  const over=limit>0&&bytes>limit;
  const allowed=preview.allowed!==false;
  const evList=Array.isArray(preview.evidence)?preview.evidence:[];
  const prev=preview.previous;
  let prevHtml='';
  if(prev&&typeof prev==='object'){
    const prevBody=typeof prev.body==='string'?prev.body:'';
    const prevEvCount=Array.isArray(prev.evidence)?prev.evidence.length:(prev.evidenceCount??null);
    const addedCount=Array.isArray(prev.added)?prev.added.length:null;
    const removedCount=Array.isArray(prev.removed)?prev.removed.length:null;
    const deltaBits=[
      prev.version!=null?`旧卡 v${prev.version}`:'',
      prevEvCount!=null?`原依据 ${prevEvCount} 条 → 现 ${evList.length} 条`:'',
      addedCount!=null?`新增 ${addedCount} 条`:'',
      removedCount!=null?`移除 ${removedCount} 条`:''
    ].filter(Boolean).join(' · ');
    prevHtml=`<div class="probe-verdict warn"><b>同名旧卡合并对比（需重新核准，不静默沿用旧审）</b>${deltaBits?`<small>${h(deltaBits)}</small>`:''}${renderTextDiffHtml(prevBody,preview.body||'')}</div>`;
  }
  const evHtml=evList.length
    ?`<details class="panel"><summary>完整依据列表（${evList.length} 条 · 不截断）</summary><div class="stack">${evList.map((r,idx)=>`<div class="evidence-item"><div class="row"><small>#${idx+1} · ${h(r.claim||r.id||'依据')} · v${h(r.version??'—')}</small>${r.reviewState?badge(REVIEW_STATE_LABELS[r.reviewState]||r.reviewState,r.reviewState!=='approved'&&r.reviewState!=='ratified'):''}</div>${r.body?`<div class="body">${h(redact(r.body))}</div>`:''}</div>`).join('')}</div></details>`
    :'';
  return `<div class="stack card-preview-live" data-testid="card-preview">
    <div class="row"><b>${h(prose(preview.claim||'未命名主题卡',80))}</b>${badge(allowed?'允许提炼并核准':'暂不可核准',!allowed)}</div>
    <div class="byte-meter${over?' warn':''}"><div class="row"><small>带包装 UTF-8 字节预算</small><b>${bytes} / ${limit||'—'} B${over?'（超出 '+(bytes-limit)+' B）':limit?'（余 '+(limit-bytes)+' B）':''}</b></div><div class="meter-track"><div class="meter-fill${over?' warn':''}" style="width:${pct}%"></div></div></div>
    ${!allowed||preview.reason?`<div class="probe-verdict ${allowed?'muted-box':'warn'}"><b>${allowed?'预览说明':'阻断原因'}</b><p>${h(preview.reason||'当前预览未通过校验，请精简正文或拆分为多张主题卡。')}</p></div>`:''}
    <div><small>完整卡片正文预览（共 ${String(preview.body||'').length} 字，无 70 字截断）</small><div class="body">${h(redact(preview.body||''))}</div></div>
    ${prevHtml}
    ${evHtml}
    ${preview.stamp?`<small class="muted">预览校验指纹：<code>${h(String(preview.stamp).slice(0,16))}</code>（任何改动均会刷新指纹并重置确认勾选）</small>`:''}
  </div>`;
}
function renderTraceListHtml(traces){
  const list=Array.isArray(traces)?traces:[];
  if(!list.length)return empty('暂无逐轮注入追踪记录','仅真实对话触发的上下文装入检查会记录在此；试查检索不会伪造注入追踪。');
  return list.map((tr,idx)=>{
    const rows=Array.isArray(tr.rows)?tr.rows:[];
    const loadedRows=rows.filter(r=>['injected','loaded'].includes(r.stage));
    const droppedRows=rows.filter(r=>['skipped','dropped','budget'].includes(r.stage));
    const totalBytes=loadedRows.reduce((s,r)=>s+Number(r.bytes||0),0);
    return `<div class="item stack trace-round" data-testid="trace-round-${idx}"><div class="row"><b>${tr.at?date(tr.at):'最近一轮'} · ${({snapshot:'首轮选取',runtime:'逐轮选取',request:'请求核验'})[tr.phase]||'记录'}</b><div class="actions">${tr.phase==='request'?badge(`已核实装入 ${loadedRows.length} 条 · ${totalBytes} B`):badge(`插件选中 ${rows.filter(r=>r.stage==='selected').length} 条`)}${droppedRows.length?badge(`未装入 ${droppedRows.length} 条`,true):''}</div></div>${rows.length?`<div class="trace-rows">${rows.map(r=>{
      const [stLabel,stTone]=TRACE_STAGE_LABELS[r.stage]||[r.stage||'已记录','muted'];
      const need=Number(r.need??0),avail=Number(r.available??0),used=Number(r.bytes??0);
      const short=used===0&&need>avail?need-avail:0;
      return `<div class="trace-row"><div class="row"><span>${detailButton(r.id,String(r.id).slice(0,12)+' · v'+(r.version??'—'))}</span>${badge(stLabel,stTone==='warn')}</div><small>所需 <b>${need} B</b> · 可用 <b>${avail} B</b>${loadedRows.includes(r)?` · 实装 <b>${used} B</b>`:''}${short?` · <b class="warn-txt">差 ${short} B</b>`:''}</small>${r.reason?`<div class="muted">原因：${h(r.reason)}</div>`:''}</div>`;
    }).join('')}</div>`:'<small class="muted">本轮无候选记录进入预算追踪。</small>'}</div>`;
  }).join('');
}
function renderFourStatesHtml(x,current,att,inboxItem,traceRow){
  const approvedLabel=inboxItem?.reviewState
    ?(REVIEW_STATE_LABELS[inboxItem.reviewState]||inboxItem.reviewState)
    :(x.status==='pending'?'待核':x.source==='reviewer'&&current&&x.kind!=='core'?'历史审核':x.source==='operator'?'手动录入':x.kind==='core'&&x.source==='reviewer'&&current?'已审核人格':x.source==='legacy'?'历史迁移（待追认）':current?'活跃':'未生效');
  const approvedWarn=x.status==='pending'||!current||['legacy','historical','ratify','recheck','stale','conflict','invalid'].includes(inboxItem?.reviewState);
  const switchPaused=(x.kind==='card'&&(!att.cards||!att.context))||(x.kind==='preference'&&(!att.preferences||!att.context))||(x.kind==='goal'&&!att.goals);
  const eligLabel=inboxItem&&typeof inboxItem.eligible==='boolean'
    ?(inboxItem.eligible?'当前可参考':'暂不可参考')
    :(!current||x.conflict||x.status==='pending'?'暂不可参考':switchPaused?'开关已暂停':'当前可参考');
  const eligWarn=eligLabel!=='当前可参考';
  const hitLabel=traceRow?(['excluded','filtered'].includes(traceRow.stage)?'本轮未命中':['skipped','dropped','budget'].includes(traceRow.stage)?'本轮命中未装入':'最近轮次已命中'):'暂无最近追踪';
  const verified=['loaded','injected'].includes(traceRow?.stage);
  const loadLabel=!traceRow?'暂无最近追踪':verified?`已装入 ${traceRow.bytes} B`:
    traceRow.stage==='selected'?'插件选中，未核实请求':traceRow.stage==='unverified'?'宿主请求未核实':
    `未装入（需 ${traceRow.need??0} / 可用 ${traceRow.available??0} B）`;
  const loadWarn=!!traceRow&&!verified;
  return `<div class="four-states" data-testid="four-states">
    <div class="fs-cell${approvedWarn?' warn':' ok'}"><small>1. 核准态</small><b>${h(approvedLabel)}</b></div>
    <div class="fs-cell${eligWarn?' warn':' ok'}"><small>2. 可参考态</small><b>${h(eligLabel)}</b></div>
    <div class="fs-cell${traceRow&&hitLabel.includes('已命中')?' ok':''}"><small>3. 最近命中</small><b>${h(hitLabel)}</b></div>
    <div class="fs-cell${loadWarn?' warn':traceRow?' ok':''}"><small>4. 实际装入</small><b>${h(loadLabel)}</b></div>
  </div>`;
}
Desk.prototype.renderReviewInbox=async function(){
  const libName=this.catalog.entries.find(x=>x.id===this.library)?.name||this.library;
  this._refreshStage='读取待你过目收件箱';
  let data,fallbackNote='';
  try{
    data=await this.req('review-inbox',{});
  }catch(e){
    if(e?.authExpired)throw e;
    const rev=await this.req('review').catch(er=>{if(er?.authExpired)throw er;return {plans:[],events:[],receipts:[]}});
    data={memories:[],cards:[],plans:rev.plans||[],suggestions:[],quota:null,traces:[]};
    fallbackNote=`<div class="probe-verdict warn"><b>收件箱接口暂未就绪（${h(e.message)}）</b><p class="muted">已降级展示已有待审方案；后端接入 <code>review-inbox</code> 后将完整呈现待核记忆、历史追认、待核主题卡、配额与逐轮注入追踪。</p></div>`;
  }
  this._inboxData={library:this.library,space:this.space,data};
  const memories=Array.isArray(data.memories)?data.memories:[];
  const cards=Array.isArray(data.cards)?data.cards:[];
  const plans=Array.isArray(data.plans)?data.plans:[];
  const suggestions=Array.isArray(data.suggestions)?data.suggestions:[];
  const traces=Array.isArray(data.traces)?data.traces:[];
  const quota=data.quota||null;
  const tab=['memories','cards','plans','suggestions','traces'].includes(this.inboxTab)?this.inboxTab:'memories';
  this.inboxTab=tab;
  const validKeys=new Set([...memories,...cards].filter(x=>(x.allowed!==false||x.action==='approve-card')&&x.action).map(x=>`${x.id}|${x.version}|${x.action}`));
  for(const k of [...this.inboxSel])if(!validKeys.has(k))this.inboxSel.delete(k);

  const scopeLine=`<div class="scope row"><b>待你过目 · ${h(libName)} / ${h(this.info.name)}</b><small>${this.info.db?'本机路径：'+h(this.info.db):'当前空间待核总览'} · 追认与核准须人工显式点选确认，模型不代签</small></div>`;
  const quotaHtml=renderQuotaBarHtml(quota);
  const delegations=Array.isArray(data.delegations)?data.delegations:[];
  const delegationsHtml=delegations.length
    ?`<div class="stack" data-testid="delegations"><div class="row"><b>受控代办授权</b><small>仅限所列对象版本、动作、次数与期限；可随时撤销；不含改文、人格、授权与跨库</small></div>${delegations.map(g=>{
      const st=g.state==='active'?'生效中':g.state==='expired'?'已过期':g.state==='exhausted'?'次数已用完':'已撤销';
      return `<div class="item delegation-item"><div class="row"><b>委托 ${h(String(g.id).slice(0,10))}</b>${badge(st,g.state!=='active')}<small>剩余 ${g.remaining} / ${g.count} 次 · 到期 ${g.expiresAt?date(g.expiresAt):'未知'} · 对象 ${g.targetCount} 个</small></div><small>会话 ${h(g.sessionHint||'未知')} · 动作 ${h((g.actions||[]).join(' / '))}</small>${this.edit&&g.state==='active'?btn('撤销委托','inboxRevokeGrant',{id:g.id},'slim'):''}</div>`;
    }).join('')}</div>`
    :'';
  const resSnap=this._inboxResult&&this._inboxResult.library===this.library&&this._inboxResult.space===this.space?this._inboxResult:null;
  const resHtml=resSnap?`<div class="feedback-card ${resSnap.results.some(r=>!r.ok)?'warn':'ok'}" data-testid="inbox-batch-result"><div class="row"><b>最近一次批量处理结果（成功 ${resSnap.results.filter(r=>r.ok).length} / 共 ${resSnap.results.length} 条）</b>${btn('清除结果','dismissInboxResult',{},'slim ghost')}</div><div class="stack">${resSnap.results.map(r=>`<div class="row"><span>${detailButton(r.id,String(r.id).slice(0,12))}${r.version!=null?' · v'+r.version:''}</span>${badge(r.ok?'已处理':'未通过',!r.ok)}${r.ok&&this.edit?btn('撤销核准','inboxUndo',{id:r.id,version:r.version},'slim'):''}<small>${h(r.reason||(r.ok?'已完成':'未写入'))}</small></div>`).join('')}</div></div>`:'';

  const inboxSubtabs=`<div class="inbox-tabs" role="tablist" aria-label="待你过目分类">
    <button type="button" role="tab" aria-selected="${tab==='memories'}" class="subtab-btn${tab==='memories'?' active':''}" data-act="inboxTab" data-json="&quot;memories&quot;">待核记忆 / 历史追认 (${memories.length})</button>
    <button type="button" role="tab" aria-selected="${tab==='cards'}" class="subtab-btn${tab==='cards'?' active':''}" data-act="inboxTab" data-json="&quot;cards&quot;">待核主题卡 (${cards.length})</button>
    <button type="button" role="tab" aria-selected="${tab==='plans'}" class="subtab-btn${tab==='plans'?' active':''}" data-act="inboxTab" data-json="&quot;plans&quot;">待审方案 (${plans.length})</button>
    <button type="button" role="tab" aria-selected="${tab==='suggestions'}" class="subtab-btn${tab==='suggestions'?' active':''}" data-act="inboxTab" data-json="&quot;suggestions&quot;">自动建议 (${suggestions.length})</button>
    <button type="button" role="tab" aria-selected="${tab==='traces'}" class="subtab-btn${tab==='traces'?' active':''}" data-act="inboxTab" data-json="&quot;traces&quot;">注入追踪 (${traces.length})</button>
  </div>`;

  const renderCheckList=(items,emptyTitle,emptyTip)=>{
    const selCount=this.inboxSel.size;
    const batchBar=this.edit?`<div class="batch-bar" id="inbox-batch-bar" data-testid="inbox-batch-bar"><div class="row"><small>已勾选 <b id="inbox-sel-count">${selCount}</b> 项（须显式勾选后点击核准，不默认全选）</small><div class="actions">${btn('批量核准所选','inboxBatch',{},'primary slim')}${tab==='cards'?btn('批量改名','renameCards',{},'slim')+btn('驳回所选','dismissCards',{},'slim'):''}${btn('为勾选签发受控代办','inboxDelegate',{},'slim')}${btn('清空勾选','inboxClearSel',{},'slim')}</div></div></div>`:'';
    const rowsHtml=items.map(x=>{
      const key=`${x.id}|${x.version}|${x.action||''}`;
      const allowed=x.allowed!==false&&!!x.action;
      const checked=this.inboxSel.has(key);
      const actLabel=REVIEW_ACTION_LABELS[x.action]||x.action||'核准';
      const stLabel=REVIEW_STATE_LABELS[x.reviewState]||STATUS_TEXT[x.status]||x.reviewState||'待核';
      const confNote=typeof x.confidence==='number'?`<small class="muted">来源自评 ${x.confidence.toFixed(2)}</small>`:'';
      return `<div class="item inbox-item" data-item-id="${h(x.id)}"><div class="row"><label class="inbox-pick">${this.edit?`<input type="checkbox" class="inbox-chk" data-key="${h(key)}" ${checked?'checked':''} ${allowed||tab==='cards'?'':'disabled'} aria-label="勾选 ${h(prose(x.claim,40))}">`:''}${badge(kinds[x.kind]||x.kind)}<b>${h(prose(x.claim,120))}</b></label><div class="actions">${badge(stLabel,x.reviewState!=='approved'&&x.reviewState!=='ratified')}${badge(x.eligible?'当前可参考':'暂不可参考',!x.eligible)}</div></div><p class="body">${h(redact(x.body))}</p><small>v${x.version} · 来源 ${h(x.source?prose(translate(x.source,x.source),60):'未记录')} · ${x.at?date(x.at):''} ${confNote}</small>${x.reason?`<div class="muted">说明：${h(x.reason)}</div>`:''}<div class="actions">${btn('核对详情','inspectPlanTarget',{id:x.id},'slim')}${this.edit&&tab==='cards'?btn('修改标题和依据','editDraft',{id:x.id,version:x.version},'slim')+btn('驳回','dismissCards',{id:x.id,version:x.version},'slim'):''}${this.edit?(allowed?btn(actLabel,'inboxSingle',{id:x.id,version:x.version,action:x.action},'primary slim'):`<button type="button" class="slim" disabled title="${h(x.reason||'当前不可执行')}">${h(actLabel)}（不可用）</button>`):''}</div></div>`;
    }).join('');
    return batchBar+(rowsHtml||empty(emptyTitle,emptyTip));
  };

  let bodyHtml='';
  if(tab==='memories')bodyHtml=renderCheckList(memories,'暂无待核记忆或历史追认项','所有已核准或待处理的记忆候选都在此处集中呈现，逐条勾选后由你明确追认或确认。');
  else if(tab==='cards')bodyHtml=(this.edit?`<div class="row"><small>空闲时从已核准且尚未制卡的记忆中提炼草稿。核准后才可参考。</small>${btn('立即查找并生成草稿','discoverCards',{},'slim')}</div>`:'')+
    renderCheckList(cards,'暂无待核主题卡','可到「大脑中枢」自行选择多条记忆提炼主题卡。');
  else if(tab==='plans'){
    const pendingPlans=plans.filter(p=>p.state==='pending'||!p.state);
    bodyHtml=(pendingPlans.length?pendingPlans:plans).map(p=>`<div class="item"><div class="row"><b>${h(planNames[p.kind]||p.kind)} · v${p.version}</b>${badge(p.state==='pending'?'待审核':labels[p.state]||p.state,p.state==='pending')}</div><small>方案 ${h(String(p.id||'').slice(0,8))} · 对象 ${h(String(p.target||'').slice(0,12))}${p.created?' · '+date(p.created):''}</small>${renderTextDiffHtml(p.preview?.before,p.text||p.preview?.after)}<div class="actions">${btn('核对目标记录','inspectPlanTarget',{id:p.target,planId:p.id},'slim')}${this.edit&&p.state==='pending'?btn('审核并执行','approve',{id:p.id,target:p.target,kind:p.kind,summaryText:`${planNames[p.kind]||p.kind} · v${p.version}`},'primary slim')+btn('驳回','reject',{id:p.id,target:p.target},'slim'):''}</div></div>`).join('')||empty('暂无待审方案','可在记忆详情提交更正/归档提案，或等待自主反思产出新方案。');
  }else if(tab==='suggestions'){
    const grouped=new Map();
    for(const sg of suggestions){
      const gk=sg.key||sg.kind+'|'+(sg.title||sg.claim||sg.reason||sg.id||'');
      const cur=grouped.get(gk)||{item:sg,count:0};
      cur.count++;grouped.set(gk,cur);
    }
    const deduped=[...grouped.values()];
    const renderSug=({item:sg,count})=>`<div class="item"><div class="row"><b>${h(prose(sg.title||sg.claim||sg.reason||'自动建议',100))}</b>${count>1?badge('合并 '+count+' 条相似建议'):''}${sg.kind?badge(translate(sg.kind,sg.kind)):''}</div>${sg.reason?`<p class="muted">${h(prose(sg.reason,200))}</p>`:''}${sg.id?`<div class="actions">${btn('查看相关对象','inspectPlanTarget',{id:sg.target||sg.id},'slim')}</div>`:''}</div>`;
    const top=deduped.slice(0,5).map(renderSug).join('');
    const rest=deduped.slice(5);
    bodyHtml=(top||empty('暂无自动建议','重复的自动反思建议会在此自动合并折叠，不打扰日常审核。'))+(rest.length?block(`展开其余 ${rest.length} 组已折叠建议`,rest.map(renderSug).join('')):'');
  }else{
    bodyHtml=renderTraceListHtml(traces);
  }
  return split(card('待你过目 · 统一审核收件箱',scopeLine+fallbackNote+quotaHtml+delegationsHtml+resHtml+inboxSubtabs+`<div class="stack">${bodyHtml}</div>`),
    `<div id="detail">${card('记录核对与四态详情',empty('点击左侧任意条目的「核对详情」','可原地查看完整正文、依据版本、四态与原地核准操作。'))}</div>`);
};
Desk.prototype.render=async function(page){
  this.rows=[];
  const {counts,cfg,paused,auto}=this.info;
  const total=fn=>counts.filter(fn).reduce((n,x)=>n+x.n,0);
  const metric=(name,n)=>`<div class="metric"><small>${name}</small><b>${n.toLocaleString('zh-CN')}</b></div>`;
  if(page==='diary')return this.journal();
  if(page==='links')return this.linksPage();
  if(page==='atlas')return this.mapMarkup();
  if(page==='reflection'||page==='recall'){
    const evoTab=this.evoTab||'discover';
    const evoTabBar=active=>`<div class="subtabs">
        <button type="button" class="subtab-btn${active==='inbox'?' active':''}" data-act="evoTab" data-json="&quot;inbox&quot;">待你过目</button>
        <button type="button" class="subtab-btn${active==='discover'?' active':''}" data-act="evoTab" data-json="&quot;discover&quot;">发现与反思</button>
        <button type="button" class="subtab-btn${active==='trials'?' active':''}" data-act="evoTab" data-json="&quot;trials&quot;">试验与成长</button>
        <button type="button" class="subtab-btn${active==='replay'?' active':''}" data-act="evoTab" data-json="&quot;replay&quot;">记忆回放</button>
      </div>`;
    if(page==='reflection'&&evoTab==='inbox'){
      return evoTabBar('inbox')+await this.renderReviewInbox();
    }
    if(page==='reflection'&&evoTab==='replay'){
      return evoTabBar('replay')+await this.renderReplayBody();
    }
    if(page==='reflection'&&evoTab==='trials'){
      this._refreshStage='读取成长试验';
      return evoTabBar('trials')+(await this.progressPage('trials'))+(await this.sharing());
    }
    this._refreshStage='读取审核队列';
    const {events,plans,receipts,turns}=await this.req('review');
    this._lastLoadedPlans=plans;
    if(page==='recall'){
      const libName=this.catalog.entries.find(x=>x.id===this.library)?.name||this.library;
      const search=`<p class="muted">在当前 <b>${h(libName)} / ${h(this.info.name)}</b> 执行相关性检索（仅试查，不写入对话或回执）。</p><form class="filter" data-op="search"><input name="q" required placeholder="输入主题或日期，如 周报格式、2026-05-01" aria-label="检索词">${submit('混合检索')}</form><div id="hits">${empty('查找与任务有关的证据','支持关键词、日期、关系和已启用的本机向量；下方与右侧回执才代表真实送入过对话的记录。')}</div>`;
      const evaluation=r=>{
        const x=r.result.experiment;
        if(!this.edit||!x)return '';
        if(r.rated)return badge('已评价');
        if(x.degraded||r.labels?.includes(null))return badge(x.degraded?'降级轮次不参与试验':'依据已变化，不再评价');
        return block('评价任务结果',form('outcome',hiddenValue('task',r.task)+
          selectBox('success','任务完成情况',[['','请选择'],['yes','成功'],['no','未完成']])+
          selectBox('vote','用户评价',[['','请选择'],['1','有帮助'],['-1','无帮助']])+
          selectBox('correct','最有价值的依据',[['','没有合适依据'],...x.options.map((id,i)=>[id,(r.labels?.[i]||'依据')+' · '+id.slice(0,12)])]),'提交独立评价'));
      };
      const log=receipts.map(r=>`<div class="item">${tag(date(r.at),r.result.bytes+' 字节')}${r.result.plan?badge(translate(r.result.plan.level)+' · 上限 '+r.result.plan.tokens):''}${evaluation(r)}${r.result.shown.map(x=>`<div class="actions">${detailButton(x.id,x.id.slice(0,12)+' · v'+x.version)}${this.edit?[1,-1].map(signal=>btn(signal>0?'有用':'误召','rate',{signal,object:x.id,task:r.task},'slim')).join(''):''}</div>`).join('')}</div>`).join('');
      const diag=renderDeliveryDiag(events,receipts,this.info,libName);
      return split(card('逐轮注入核对',renderTurnReceipts(turns))+card('试查检索（不产生交付）',search)+card('注入回执与反馈（真实对话交付）',log||empty('近期回执中未找到记录','只有真实会话交付了本地条目才会出现在这里；试查检索不会伪造回执。'))+card('近期快照尝试与未见回执排查',diag),'<div id="detail"></div>');
    }
    const actions=this.edit?`<div class="actions">${btn('分析新事件','reflect',{},'primary')}${btn(paused?'恢复反思':'暂停反思','controls',{paused:!paused})}</div>`:'';
    const nowSec=Math.floor(Date.now()/1000);
    const renderPlan=p=>{
      const expired=p.state==='pending'&&p.expires<=nowSec;
      const blockedByPause=p.state==='pending'&&!expired&&paused;
      const stateBadge=expired?badge('已过期（无法执行）',true)
        :blockedByPause?badge('待审（反思已暂停）',true)
        :badge(p.state==='pending'?'待审核':labels[p.state]||p.state,p.state==='pending');
      const beforeRaw=p.preview?.before;
      const beforeStr=typeof beforeRaw==='string'?prose(beforeRaw,260):String(beforeRaw??'');
      const beforeCut=typeof beforeRaw==='string'&&beforeRaw.length>=600?'（后端预览截取前 600 字，完整原文请点「核对目标记录」）':'';
      const afterRaw=p.preview?.after;
      const fullAfterStr=String(p.text||afterRaw||'');
      const afterStr=typeof afterRaw==='string'?prose(afterRaw,260):String(afterRaw??'');
      let diffNote='',fullTextBlock='';
      if(['correct','core'].includes(p.kind)){
        const bSafe=typeof beforeRaw==='string'?redact(beforeRaw):'';
        const aSafe=redact(fullAfterStr);
        let idx=0;while(idx<bSafe.length&&idx<aSafe.length&&bSafe[idx]===aSafe[idx])idx++;
        if(idx>120&&(idx<bSafe.length||idx<aSafe.length)){
          const from=Math.max(0,idx-12);
          diffNote=`<div class="probe-verdict muted-box"><b>关键差异（第 ${idx+1} 字起）</b><div class="muted">原：…${h(bSafe.slice(from,from+90))}</div><div>改：…${h(aSafe.slice(from,from+90))}</div></div>`;
        }
        if(fullAfterStr.length>240||(typeof beforeRaw==='string'&&beforeRaw.length>240)){
          fullTextBlock=block(`展开核对完整提案正文（已脱敏，建议 ${aSafe.length} 字）`,`<div class="stack"><div><b>完整建议正文</b><div class="body">${h(aSafe)}</div></div><div><b>原正文预览${beforeCut||'（共 '+bSafe.length+' 字）'}</b><div class="body">${h(bSafe||'（空）')}</div></div></div>`);
        }
      }
      const kindExplain={
        correct:`<div><b>修改内容</b>：将原记录（v${p.version}）标为「已更正」，并创建新正文记录。</div><div class="muted">原正文${beforeCut}：${h(beforeStr||'（空）')}</div><div>建议新正文：${h(prose(fullAfterStr,260))}</div>${diffNote}${fullTextBlock}`,
        confirm:`<div><b>修改内容</b>：仅确认当前已有正文（v${p.version}）从「待核」转为「活跃」，<b>不改写正文</b>。</div><div class="muted">当前正文预览${beforeCut}：${h(beforeStr||'（空）')}</div>`,
        archive:`<div><b>修改内容</b>：将对象（v${p.version}）状态改为「归档」（不再参与常规检索，历史版本保留）。</div><div class="muted">对象原正文预览${beforeCut}：${h(beforeStr||'（空）')}</div>${p.text?`<div class="muted">归档说明：${h(prose(p.text,160))}</div>`:''}`,
        protect:`<div><b>修改内容</b>：将对象（v${p.version}）状态改为「保护」（降低衰减；注：长期目标设为保护后将不再参与自动参考）。</div><div class="muted">对象预览${beforeCut}：${h(beforeStr||'（空）')}</div>`,
        classify:`<div><b>修改内容</b>：仅调整对象（v${p.version}）的分区为「${h(translate(p.text||'',p.text||'未指定'))}」，<b>不改写正文</b>。</div>`,
        core:`<div><b>修改内容</b>：基于本地有效依据（v${p.version}）生成或修订已审核人格核心。</div><div class="muted">依据预览${beforeCut}：${h(beforeStr||'（空）')}</div><div>建议人格正文：${h(prose(fullAfterStr,260))}</div>${diffNote}${fullTextBlock}`,
        resolve:`<div><b>修改内容</b>：人工采信本条资料主张（v${p.version}）以解决冲突，保留其他冲突记录待核。</div><div class="muted">主张原文${beforeCut}：${h(beforeStr||'（空）')}</div>`,
        tune:`<div><b>修改内容</b>：仅调整排序权重参数（<b>不改写正文</b>）：${h(String(p.preview?.before??'—'))} → ${h(String(p.preview?.after??'—'))}</div><div class="muted">${p.query?'触发问题：'+h(prose(p.query,120))+(p.baseline?.position?' · 基线第 '+p.baseline.position+' 位':''):'未附带对照问题'}</div>`,
        focus:`<div><b>修改内容</b>：仅调整主题卡内已有摘录顺序（不增删事实）。</div><div class="muted">调整前：${h(beforeStr)}</div><div>调整后：${h(afterStr)}</div>`
      }[p.kind]||`<div class="muted">操作类型：${h(planNames[p.kind]||p.kind)}</div>`;
      const whyLine=p.assessment?.reason
        ?`<p class="note">模型意见（${h(p.assessment.decision||'已评估')}）：${h(prose(p.assessment.reason,200))}</p>`
        :`<small>理由与评估：未附带模型理由（人工发起或无评估意见）</small>`;
      const precond=p.state==='pending'
        ?`<small>执行条件：目标须仍为 v${p.version} · 有效期至 ${date(p.expires)}${expired?'（<b>已过期，无法执行</b>；请驳回或回到原记录重新发起）':''}${blockedByPause?' · <b>反思已暂停</b>，恢复反思后方可执行':''}</small>`
        :'';
      let resultLine='',resultBtns='';
      if(p.state==='done'){
        if(p.kind==='correct'&&p.result?.id){
          resultLine=`<small>执行结果：已执行（${p.applied?date(p.applied)+' · ':''}新记录 ${h(p.result.id.slice(0,8))} v${p.result.version}，原记录已标为「已更正」）。${p.outcome?`后续反馈：有用 ${p.outcome.positive} / 误召 ${p.outcome.negative}`:'尚无执行后的效果证据。'}</small>`;
          resultBtns=btn('查看更正后的新记录','inspectPlanTarget',{id:p.result.id,planId:p.id},'slim primary')+btn('查看被替代原记录','inspectPlanTarget',{id:p.target,planId:p.id},'slim');
        }else if(p.kind==='tune'){
          const pos=p.result?.position!=null?'排名第 '+p.result.position:'未进前排';
          const sc=p.result?.score!=null?' · 得分 '+p.result.score.toFixed(3):'';
          resultLine=`<small>执行结果：调权已执行（对照评估：${pos}${sc}）。${p.outcome?`后续反馈：有用 ${p.outcome.positive} / 误召 ${p.outcome.negative}`:'尚无后续真实任务效果证据。'}</small>`;
        }else{
          resultLine=`<small>执行结果：已执行${p.applied?'（'+date(p.applied)+'）':''}。${p.outcome?`后续反馈：有用 ${p.outcome.positive} / 误召 ${p.outcome.negative}`:'尚无执行后的效果证据。'}</small>`;
          if(p.result?.id)resultBtns=btn('核对执行后记录','inspectPlanTarget',{id:p.result.id,planId:p.id},'slim primary');
        }
      }else if(p.state==='undone'){
        const udesc=p.kind==='correct'?'原记录已恢复，更正产生的新记录已归档':p.kind==='tune'?`排序权重已还原至 ${p.preview?.before}`:'已按原版本恢复';
        resultLine=`<small>撤销结果：${h(udesc)}${p.automaticRollback?'（系统检测到误召后自动回退）':''}。</small>`;
        resultBtns=btn('查看恢复后的原记录','inspectPlanTarget',{id:p.target,planId:p.id},'slim');
      }else if(p.state==='rejected'){
        resultLine='<small>处理结果：已驳回，未修改任何记录。</small>';
      }
      const opBtns=this.edit?(p.state==='pending'
        ?(expired||blockedByPause
          ?`<button type="button" class="slim" disabled title="${expired?'方案已过期':'请先恢复反思'}">审核并执行（不可用）</button>`+btn('驳回','reject',{id:p.id,target:p.target},'slim')
          :btn('审核并执行','approve',{id:p.id,target:p.target,kind:p.kind,summaryText:`${planNames[p.kind]||p.kind} · 目标 ${p.target.slice(0,8)} v${p.version}`},'primary slim')+btn('驳回','reject',{id:p.id,target:p.target},'slim'))
        :p.state==='done'?btn('撤销执行','undo',{id:p.id,target:p.target,resultId:p.result?.id||'',kind:p.kind},'slim'):''):'';
      const focused=this.focusPlanId&&this.focusPlanId===p.id;
      return `<div id="plan-${h(p.id)}" class="item${focused?' plan-focus':''}"><div class="row"><b>${h(planNames[p.kind]||p.kind)} · 基于 v${p.version}</b>${stateBadge}</div>
        <small>方案 ${h(p.id.slice(0,8))} · 对象 ${h(p.target.slice(0,12))} · 发起于 ${date(p.created)}${p.event?' · 来源事件 #'+h(String(p.event).slice(0,10)):' · 来源：人工/工作台发起'}</small>
        ${kindExplain}${whyLine}${precond}${resultLine}
        <div class="actions">${btn('核对目标记录','inspectPlanTarget',{id:p.target,planId:p.id},'slim')}${resultBtns}${opBtns}</div>
        ${jsonBlock('方案完整字段与依据',p)}</div>`;
    };
    const missingFocused=this.focusPlanId&&!plans.some(p=>p.id===this.focusPlanId)
      ?`<div class="note">当前列表仅展示最近 80 条方案，未在其中找到方案 ${h(this.focusPlanId.slice(0,8))}。</div>`:'';
    const history=plans.filter(p=>p.state!=='pending'&&p.id!==this.focusPlanId);
    const list=plans.filter(p=>p.state==='pending'||p.id===this.focusPlanId).map(renderPlan).join('')+
      (history.length?block('已处理方案 · '+history.length,history.map(renderPlan).join('')):'');
    let progressHtml='';
    try{
      this._refreshStage='读取成长状态';
      progressHtml=await this.progressPage('discover');
    }catch(e){
      if(e?.authExpired)throw e;
      progressHtml=`<div class="feedback-card warn"><b>成长概览读取失败（审核队列已核实加载，未自动重发）</b><p>读取成长状态时出错（${h(e.message)}），下方审核队列为服务端最新数据。</p><div class="actions">${btn('重试读取成长概览','refresh',{},'slim')}</div></div>`;
    }
    const evoTabs=evoTabBar('discover');
    return evoTabs+progressHtml+split(card('审核队列',actions+`<div class="actions">${btn('打开「待你过目」四类收件箱与注入追踪','openInbox',{},'slim primary')}${badge(auto?.mode==='ordinary'?'允许调权与卡片优化':auto?'限时授权':'仅人工审核')}${badge(paused?'已暂停':'自动反思',paused)}</div><small>消费至事件 #${this.info.cursor} · 本列表展示最近 ${plans.length} 条方案（最多 80 条）</small>${missingFocused}`+(list||empty('没有待处理方案','可从记忆详情提交建议，或根据任务反馈生成方案。'))),
      '<div id="detail"></div>',!this.focusId&&!this.memDetailOpen)+
      block('最近事件',events.slice(0,12).map(x=>`<div class="item"><div class="row">${badge(translate(x.type,"已记录"))}<small>#${x.seq} · ${h(translate(x.module,"系统"))}</small></div>${jsonBlock(date(x.at),x)}</div>`).join('')||empty('尚无事件'));
  }
  if(page==='replay')return this.renderReplayBody();
  if(page==='resources'||page==='spaces'||page==='models'){
    this._refreshStage='读取系统状态';
    const sysData=await this.req('system');
    this._lastSystem=sysData;
    const {vectors:v,grants,audit,providers,host,job}=sysData;
    const active=host?.model&&Date.now()/1000-host.at<90;
    const services=card('DSH 后台模型',`<p>${active?h(host.provider)+' / '+h(host.model)+' · '+h(host.status):'等待审核宿主完成对话'}</p>
      <small>后台沿用本库的授权选择。连续空闲 5 分钟且资源充足时评估方案。对话恢复即让出资源。按功能使用经授权的证据，日记仅向本空间的提炼模型提交合规原句。</small>`+
      (job?jsonBlock('资料提炼进度 · '+({waiting:'等待空闲',working:'提炼中',done:'完成',changed:'模型已更换',failed:'未完成'})[job.state],job):'')+
      (providers.items.length?jsonBlock('旧版本机服务清单（不参与自动生成）',providers.items):''));

    const setTab=page==='models'?'models':page==='spaces'?'spaces':(this.settingsTab||'semantic');
    const settingsTabs=`<div class="subtabs">
      <button type="button" class="subtab-btn${setTab==='semantic'?' active':''}" data-act="settingsTab" data-json="&quot;semantic&quot;">语义与维护</button>
      <button type="button" class="subtab-btn${setTab==='spaces'?' active':''}" data-act="settingsTab" data-json="&quot;spaces&quot;">空间与跨库授权</button>
      <button type="button" class="subtab-btn${setTab==='models'?' active':''}" data-act="settingsTab" data-json="&quot;models&quot;">模型与窗口</button>
      <button type="button" class="subtab-btn${setTab==='outreach'?' active':''}" data-act="settingsTab" data-json="&quot;outreach&quot;">主动发话</button>
    </div>`;
    if(setTab==='outreach')return settingsTabs+this.outreachPanel();
    if(setTab==='models')return settingsTabs+'<div class="model-stack stack">'+services+(await this.modelPage()||empty('仅可写模式可更改模型','请使用可写工作台修改模型配置。'))+'</div>';
    const permission=this.edit?block('创建独立空间',form('create',txt('name','空间名称')+'<small>保存在当前库，空间之间默认隔离。</small>'+block('自定义编号（可选）',txt('id','空间编号','','text',false)),'创建空间'))+
      block('单向授权 · 由本空间提供记录','<p>'+h(this.info.name)+' → 只读接收空间。查询和注入分别授权，到期自动失效。</p>'+(this.info.spaces.length<2?'<small>请先在本库创建另一个空间。</small>':form('permit',selectBox('reader','只读接收空间',this.info.spaces.filter(x=>x.id!==this.space).map(x=>[x.id,x.name]))+picker('ids','按名称查找记录')+txt('hours','有效小时',24,'number')+
        '<select name="scope"><option value="read">仅查询</option><option value="inject">仅注入</option></select>','授予只读访问'))+
        grants.map(g=>`<div class="item">${h(this.space)} → ${h(g.reader)} · ${g.scope==='read'?'仅查询':'仅注入'} · ${date(g.expires)} 失效 ${g.revoked?'已撤销':btn('撤销授权','revoke',{id:g.id})}${jsonBlock('范围',JSON.parse(g.refs))}</div>`).join(''))+
      block('自动执行范围',`<p class="note">${auto?.mode==='ordinary'?'普通记忆可以自动调权。须有可核对的反馈，验证不通过时自动停机。':auto?'仅限指定记录和授权时段。':'已停用，仅生成待审建议。'}</p><div class="actions">${auto?btn('停用自动执行','controls',{ordinaryMode:false}):btn('启用普通调权','controls',{ordinaryMode:true})}</div>`+
        form('auto',picker('ids','按名称选择一条记忆')+txt('hours','有效小时，最长 168',1,'number'),'改为限时授权')+(auto?.ids?dump(auto):'')):''; 
    if(setTab==='spaces')return settingsTabs+await this.libraryPanel()+this.scopePanel()+split(card('当前库 · '+this.info.spaces.length+' 个空间',this.info.spaces.map(x=>`<div class="row item"><b>${h(x.name)}</b>${badge(x.id===this.space?'当前空间':'独立空间')}</div>`).join('')+permission),await this.sharing());

    const libName=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
    const tc=this._troubleCtx&&this._troubleCtx.library===this.library&&this._troubleCtx.space===this.space?this._troubleCtx:null;
    const tcQText=tc?(tc.qMasked?'（原查询含敏感字段，已隐藏）':prose(tc.q||'',60)):'';
    const troubleBar=tc?`<section class="feedback-card warn" id="trouble-return-bar"><div class="row"><b>正在排查：${tc.kind==='delivery'?'为何未见交付回执':'刚才为何未用上语义检索'}（${h(libName)} / ${h(this.info.name)}）</b><div class="actions">${btn('← 返回原问题手动复查','returnToTrouble',{},'slim primary')}</div></div><p>原查询：${h(tcQText)}${tc.prevStats?` · 原结果：${tc.prevStats.degraded?'语义未完成（已降级）':tc.prevStats.targetSemanticHit?'本条靠语义找到':tc.prevStats.anySemanticHit?'其他结果有语义命中':'未出现语义命中'}（共 ${tc.prevStats.hitsCount??0} 条）`:''}。检查或修改后不会自动重查，请点上方按钮返回原位置手动复查。</p></section>`:'';

    const resCfg=cfg.resources;
    const swBadge=resCfg.online?badge('已开启'):badge('已关闭',true);
    const swNote=resCfg.online
      ?`当前物理库「${h(libName)}」已允许普通查询调用本机 BGE-M3（模型保留 ${resCfg.keep} 秒）。`
      :`当前物理库「${h(libName)}」的普通查询仅使用词面、时间与关系，不调用本机语义模型（注：下方手动连接测试仍会向本机模型发送测试文本）。`;
    const step1=`<div class="diag-step"><div class="row"><b>1. 语义检索开关与本库参数</b>${swBadge}</div><p class="muted">${swNote}</p><small>作用范围：当前物理库「${h(libName)}」内的全部空间。</small><div class="actions">${btn(this.edit?'调整开关与资源参数':'查看只读参数','openResParams',{},'slim')}</div></div>`;

    let covBadge,covDesc;
    if(v.total===0){
      covBadge=badge('暂无可建索引的条目（0 / 0）');
      covDesc='当前空间暂无符合条件可建向量索引的条目（仅统计活跃/深层/保护且非原文/核心/实体的记录）。有可索引条目后再检查或补齐。';
    }else if(v.count===0){
      covBadge=badge(`尚无可用索引（0 / ${v.total}）`,true);
      covDesc=`当前空间有 ${v.total} 条可建索引的记录，但尚无活动向量代次（待建 ${v.missing} 条）；请先确认服务可连后再「补齐缺失向量」。`;
    }else if(v.missing>0){
      covBadge=badge(`待补齐（可用 ${v.count} / ${v.total} · 待建 ${v.missing}）`,true);
      covDesc=`还有 ${v.missing} 条待补齐；建议优先点「补齐缺失向量」（复用已有 ${v.count} 条有效向量，仅补算缺失项），无需全量重建。`;
    }else{
      covBadge=badge(`覆盖完整（${v.count} / ${v.total} · 待建 0）`);
      covDesc=`可建索引的 ${v.total} 条记录均已有有效向量，无需重建索引；若刚才仍降级，请优先检查上方开关与下方本机服务连接。`;
    }
    const buildTxt=v.build?`最近构建任务：状态「${h(translate(v.build.phase,v.build.phase))}」 · 计划 ${v.build.total} 条${v.build.failed?' · 失败 '+v.build.failed+' 条':''}${v.build.at?' · '+date(v.build.at):''}（与当前活动可用数 ${v.count} 分开统计）。`:'最近构建任务：暂无记录。';
    const legacyTxt=`旧版不可信向量（legacy 隔离区）：${v.untrusted} 条（不参与语义检索，不计入上方可用数）。`;
    const vecActions=this.edit&&v.total>0
      ?`<div class="actions">${btn('补齐缺失向量（当前空间）','fill-vectors',{},v.missing>0?'primary slim':'slim')}</div>`+
        block('补齐/重建说明与全量重建入口',`<small>「补齐缺失向量」仅作用于当前空间「${h(this.info.name)}」，复用内容未变的已有向量、仅计算缺失项，不会自动开启开关。</small><p class="muted">全量重建会忽略现有向量并全部重新计算（覆盖已完整时通常无需使用）。</p><div class="actions">${btn('全量重建当前空间向量','rebuild',{},'slim')}</div>`)
      :(!this.edit?`<small>当前为只读模式：您可查看索引覆盖、开关与快照记录，并返回原问题手动复查。</small>`:'');
    const step2=`<div class="diag-step"><div class="row"><b>2. 本空间向量索引覆盖（仅「${h(this.info.name)}」）</b>${covBadge}</div><p class="muted">${covDesc}</p>${block('查看最近构建任务与旧向量统计',`<small>${buildTxt}</small><br><small>${legacyTxt}</small>`)}${vecActions}</div>`;

    const connObj=this._connCheck&&this._connCheck.library===this.library&&this._connCheck.space===this.space?this._connCheck:null;
    const connAction=this.edit
      ?`<p class="muted">点击后向本机模型（${h(v.model.model)}）发送固定测试文本「独立连接测试」，<b>可能触发冷加载</b>。连接成功不会自动开启开关，也不会覆盖原查询结果。</p><div class="actions">${btn('手动测试本机服务连接','testConnection',{},'slim primary')}</div>`
      :`<p class="muted">当前为只读模式：您可查看状态并返回原问题手动复查。</p>`;
    const step3=`<div class="diag-step"><div class="row"><b>3. 本机服务连接检查（仅手动触发）</b><span id="conn-badge" class="badge${connObj&&!connObj.ok?' warn':''}">${connObj?(connObj.ok?'已测：可连接':'已测：连接失败'):'未测试'}</span></div>${connAction}<div id="conn-result" aria-live="polite">${renderConnResult(connObj)}</div></div>`;

    let delivHtml='';
    try{
      this._refreshStage='读取快照投递记录';
      const revData=await this.req('review');
      delivHtml=renderTurnReceipts(revData.turns)+renderDeliveryDiag(revData.events,revData.receipts,this.info,libName,{hideSettingsLink:false});
    }catch(e){
      if(e?.authExpired)throw e;
      delivHtml=`<div class="probe-verdict warn"><b>近期快照记录读取失败</b><p class="muted">${h(e.message)}。可前往「召回与评价」或稍后重试读取。</p></div>`;
    }
    const coreWarning=this.info.coreHeld?'<p class="probe-verdict warn">当前已审核身份超过独立核心预算，整段暂缓。可调整预算或人工精简后重新核准。</p>':'';
    const delivCard=block('记忆注入与快照交付排障（为什么没看到回执？）',`<p class="muted">本库回退窗口 <b>${resCfg.context}</b> · 预留 <b>${resCfg.reserve}</b> · 独立核心预算 <b>${resCfg.coreBytes}</b> 字节 · 本空间召回上限 <b>${cfg.recall?.tokens??1600}</b>。</p>${delivHtml}<div class="actions">${btn('前往召回与回执页','page','recall','slim')}${btn(this.edit?'检查窗口与预留':'查看窗口与预留','openResParams',{},'slim')}</div>`);

    const sysPanelHtml=await this.systemPanel();
    return settingsTabs+troubleBar+sysPanelHtml+split(
      card('本机语义检索诊断与维护（含物理库全局与当前单空间作用域）',`<div class="stack">${step1}${step2}${step3}${jsonBlock('固定模型版本与完整向量元数据',v)}</div>`)+
      coreWarning+delivCard+
      (this.edit?block('配置导入与导出',btn('导出无凭证配置','export')+form('import','<input type="file" name="file" accept=".json" required>','导入业务配置')+btn('恢复空间默认值','config',{reset:true})):''),
      block('数据库与迁移',`<p>当前库的版本和原文均独立保存。</p><small>在维护窗口对全部库共同停写，再从独立副本恢复。历史版本、删除记录与切换后的更改需逐一核验。</small>${this.edit?btn('重建关键词索引','reindex'):''}`)+
      block('操作审计',audit.map(x=>`<div class="item">${h(translate(x.op))} · ${date(x.at)}${jsonBlock('详情',x)}</div>`).join('')||empty()));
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
  const memLayer=page==='memory'&&['persona','cards','units','docs'].includes(this.memLayer)?this.memLayer:(page==='memory'?'units':this.memLayer);
  if(page==='memory')this.memLayer=memLayer;
  this._refreshStage=page==='docs'||(page==='memory'&&memLayer==='docs')?'读取资料列表':'读取记录列表';
  const docsLayer=page==='docs'||(page==='memory'&&memLayer==='docs');
  const query=docsLayer&&!this.filter.q&&this.filter.status==null&&!this.focusId?{...this.filter,status:'grouped'}:this.filter;
  const {rows,n,page:index,overview}=await this.req('list',page==='memory'
    ?{group:'memory',layer:memLayer,...query}
    :{group:page,...query});this.rows=rows;
  const inbox=(page==='docs'||(page==='memory'&&memLayer==='docs'))&&this.edit?await this.req('import-inbox'):[];
  const pending=inbox.length?card('等待审核的外部资料',inbox.map(x=>block(prose(x.title,120),'<p>'+h(redact(x.text))+'</p><div class="actions">'+btn('审核导入','import-review',{id:x.id,accept:true})+btn('不采纳','import-review',{id:x.id,accept:false})+'</div>')).join('')):'';
  const libName=this.catalog.entries.find(x=>x.id===this.library)?.name||this.library;
  const readonlyTip=!this.edit&&page==='memory'?`<div class="scope row">${badge('只读浏览')}<p>当前处于 <b>${h(libName)} / ${h(this.info.name)}</b> 只读模式：可筛选列表、查看详情、试查检索与查看回执。</p></div>`:'';
  const brainOverview=page==='brain'?await this.brainPanel(libName):'';
  const layerDefs=[['persona','人格'],['cards','主题卡'],['units','记忆单元'],['docs','原文资料']];
  const layerLabel=layerDefs.find(([k])=>k===memLayer)?.[1]||'记忆库';
  const layerNav=page==='memory'?`<div class="subtabs mem-layers" role="tablist" aria-label="记忆库四层" data-testid="mem-layers">${layerDefs.map(([k,label])=>`<button type="button" role="tab" aria-selected="${memLayer===k}" class="subtab-btn${memLayer===k?' active':''}" data-act="memLayer" data-json="&quot;${k}&quot;">${label}${overview?.layers?.[k]!=null?' '+overview.layers[k]:''}</button>`).join('')}</div>`:'';
  const overviewHtml=page==='memory'?`<div class="mem-overview" data-testid="mem-overview"><div class="actions">${btn('可用主题 '+(overview?.cards??0),'memLayer',{layer:'cards'},'slim')}${btn('待你过目 '+(overview?.pending??0),'openInbox',{},'slim')}${btn('已归档 '+(overview?.archived??0),'page','archive','slim')}</div></div>`:'';
  const layerNote=page==='memory'&&(memLayer==='persona'||memLayer==='cards')
    ?`<div class="scope row"><p>${memLayer==='persona'?'人格与长期目标在「大脑」维护，必须经人工显式审核；这里是只读分层视图。':'主题卡从有效记忆提炼，可在「大脑」的主题卡工坊实时预览并核准。'}</p>${btn(memLayer==='persona'?'去大脑维护人格与目标':'去主题卡工坊','page','brain','slim')}</div>`
    :'';
  const memChoices=this.filter.status==='preference'?{preference:'仅看偏好',...STATUS_TEXT}:STATUS_TEXT;
  const choices=docsLayer?{grouped:'按原文归组',external:'外部资料',internal:'内部资料',document:'原始文档',passage:'资料片段',knowledge:'提炼知识'}:page==='brain'?{goal:'长期目标',core:'人格核心',card:'动态主题卡'}:memChoices;
  const filter=`<form class="filter" data-op="filter"><input name="q" placeholder="${page==='memory'?(docsLayer?'在当前空间查找资料':memLayer==='persona'?'筛选人格记录':memLayer==='cards'?'筛选主题卡':'筛选当前列表（按文字过滤，不走相关性排序）'):page==='brain'?'筛选本空间目标、人格或主题卡':'在当前空间查找'}" aria-label="搜索" value="${h(this.filter.q)}"><select name="status" aria-label="筛选">${opt('','全部')+Object.entries(choices).map(([k,v])=>opt(k,v,query.status)).join('')}</select>${submit(page==='memory'||page==='brain'?'筛选列表':'查询')}${this.filter.q||this.filter.status?btn('清除筛选','clearFilter',{},'slim'):''}</form>`;
  const attNow=this.info.attention||{context:true,goals:true,cards:true,preferences:true};
  const prefAddNote=!attNow.preferences
    ?'当前空间「偏好参考」已暂停：新保存的偏好仍会完整保存并可手动查找，但暂不会自动作为偏好参考进入对话（可随时前往「大脑」恢复）。'
    :!attNow.context
    ?'当前空间「相关记忆参考」总开关已关闭：新保存的偏好仍会保存并可手动查找，但暂不会自动进入对话参考（可前往「大脑」开启）。'
    :'当前空间允许自动参考偏好：选「偏好」在相关任务中可作为风格/习惯参考（不会覆盖当前明确指令）；与已有主张相反时会标为冲突待核，不会悄悄替换旧记录。';
  const goalAddNote=attNow.goals
    ?'当前空间「长期目标参考」已开启：活跃且正文不超过 360 字的目标可在相关任务中作为参考线索。'
    :'当前空间「长期目标参考」已暂停：保存后目标仍会记录并可查看，但暂不会自动进入相关任务参考（可随时在大脑页恢复开启）。';
  const addPage=page==='memory'?(memLayer==='docs'?'docs':memLayer==='units'?'memory':null):page;
  const add=this.edit&&addPage?({memory:`<div class="scope"><p><b>将保存到：${h(libName)} / ${h(this.info.name)}</b>（当前可写）。${prefAddNote}</p></div>`+
    `<form class="stack" data-op="remember"><label>类型<select name="kind">${Object.entries(kinds).slice(0,6).map(([k,v])=>opt(k,v)).join('')}</select><small>示例：选「偏好」，标题填「周报格式」，内容填「先给结论，再列风险」</small></label><label>主张或标题<input type="text" name="claim" placeholder="例如：周报格式" required></label><label>原始内容<textarea name="body" placeholder="例如：先给结论，再列风险" required></textarea></label><div class="form-error" role="alert" hidden></div><div class="actions">${submit('保存记忆')}${btn('填入示例（不自动保存）','fillExample',{},'slim')}</div></form>`,
    brain:`<div class="scope"><p><b>将设定到：${h(libName)} / ${h(this.info.name)}</b>（当前可写）。${goalAddNote}<b>设定目标不会创建定时任务、不会提醒，也不会自动执行任务。</b></p></div>`+
      `<form class="stack" data-op="goal"><label>长期目标内容<textarea name="text" maxlength="500" placeholder="例如：每周五汇总周报，跟踪交付风险" required></textarea><small>最多可保存 500 字；超过 360 字时仍可保存和查看，但不会自动进入对话参考（建议控制在 360 字以内）。</small></label><div class="form-error" role="alert" hidden></div><div class="actions">${submit('保存目标')}${btn('填入示例（不自动保存）','fillGoalExample',{},'slim')}</div></form>`,
    docs:`<div class="scope"><p><b>将导入到：${h(libName)} / ${h(this.info.name)}</b>（外部资料）。<b>来源编号</b>（如 <code>weekly.md</code>）用于识别同一份资料：首次导入留空原版本，同来源更新须核对并填写当前版本号（不会静默覆盖）。导入后自动保留<b>原文</b>、切分<b>片段</b>并规则提炼可核实的<b>结论（知识）</b>。</p></div>`+
      `<div id="doc-update-note" hidden></div>`+
      `<form class="stack" data-op="docs"><label>来源编号（唯一标识同一份资料）<input type="text" name="source" placeholder="例如：weekly.md" required></label><label>资料标题<input type="text" name="title" placeholder="例如：周报约定" required></label><label>原版本号（首次导入留空；同来源更新填当前版本号）<input type="number" name="version" placeholder="首次导入留空"></label><label>外部原文<textarea name="body" placeholder="粘贴或输入外部资料正文" required></textarea></label><div class="form-error" role="alert" hidden></div><div class="actions">${submit('核对并导入')}${btn('填入示例（不自动导入）','fillDocExample',{},'slim')}</div></form>`+
      `<div class="separator"></div>`+
      form('files','<label>批量导入 UTF-8 文本、Markdown（每份独立汇报成功、重复或失败，失败项可单份处理，无需整批重发）<input name="files" multiple required type="file" accept=".txt,.md"></label>','开始批量导入')})[addPage]:'';
  const cardAddNote=attNow.cards&&attNow.context
    ?'当前空间「主题卡参考」与「相关记忆参考」均已开启：提炼后的有效主题卡可在相关任务中作为汇总参考。'
    :'当前空间「主题卡参考」或「相关记忆参考」已暂停：提炼后的主题卡会保留在本空间并可随时查看，但暂不自动进入对话参考。';
  const addCardPanel=this.edit&&page==='brain'
    ?`<section hidden id="add-card">${card('提炼主题卡 · 实时预览工坊（本空间 1–12 条有效依据）',`<div class="scope"><p><b>将提炼到：${h(libName)} / ${h(this.info.name)}</b>${this.info.env?.label?' · '+h(this.info.env.label):''}${typeof this.info.db==='string'?' · <small>路径：'+h(this.info.db)+'</small>':''}（仅可选本空间有效本地记忆，不含推断、争议、外部资料或人格核心）。${cardAddNote}</p></div>`+
      `<form class="stack" data-op="distill"><input type="hidden" name="library" value="${h(this.library)}"><input type="hidden" name="space" value="${h(this.space)}">`+
      `<div class="card-workshop"><div class="stack"><label>主题卡标题（选填，最多 80 字；留空默认取第一条依据的主张）<input type="text" name="topic" maxlength="80" placeholder="例如：周报与汇报习惯"></label>`+
      `<div class="card-picker stack"><label>搜索并点选本空间有效记忆（已选 <b id="card-pick-count">0</b> / 12 条）<input type="search" id="card-picker-q" placeholder="输入关键词筛选，或直接从下方最近有效记忆中点选" autocomplete="off"></label>`+
      `<div id="card-selected" class="pick-chips"></div><div id="card-candidates" class="pick-list"><small class="muted">正在加载本空间可提炼记忆…</small></div></div></div>`+
      `<div class="stack card-preview-pane"><div class="row"><b>实时卡片预览与字节预算</b><small>含包装头与标题</small></div><div id="card-preview-box" aria-live="polite">${renderCardPreviewHtml(null,{count:0})}</div></div></div>`+
      `<label class="modal-check"><input type="checkbox" id="card-approve-check" name="approve"><span>我已核对上方完整正文、依据与字节预算，明确核准并立即生效（不勾选则仅存待核草稿，模型不代签）</span></label>`+
      `<div class="form-error" role="alert" hidden></div><div class="actions"><button type="submit" id="card-submit-btn" class="primary">存为待核草稿</button>${btn('刷新预览','cardRefreshPreview',{},'slim')}${btn('清空已选','cardClear',{},'slim')}${btn('收起','addCard',{},'slim ghost')}</div></form>`)}</section>`
    :'';
  const list=rows.map(x=>`<button class="record" data-record="${h(x.id)}" data-act="inspect" data-json="${h(JSON.stringify({id:x.id}))}"><div class="row">${badge(kinds[x.kind])}${x.copies>1?badge(x.copies+' 份来源'):''}<b>${x.kind==='core'&&(!x.claim||x.body.trim().startsWith(x.claim.trim())||x.claim.length>40)?'人格核心':h(prose(x.claim,80))}</b><small>${h(STATUS_TEXT[x.status])}${x.conflict?' · 冲突待核':x.current||['archived','superseded','pending'].includes(x.status)?'':' · 需核验'}</small></div>${x.kind==='core'||x.claim&&x.body.trim().startsWith(x.claim.trim())?'':`<p class="cut">${h(prose(x.body,120))}</p>`}<small>v${x.version}${x.kind==='card'?' · 依据 '+(x.evidence?.length||0)+' 条':''}　${h(x.source?prose(translate(x.source,x.source),80):'未记录来源')}　${date(x.at)}</small></button>`).join('');
  const emptyListTip=page==='brain'
    ?(this.filter.q||this.filter.status?'请清除筛选后重试，或切换目标/人格/主题卡类别。':this.edit?'可点上方「＋ 提炼主题卡」从本地记忆汇总主题卡，或点「＋ 设定目标」创建长期目标。':'当前空间暂无目标、已审核人格或主题卡。')
    :page==='memory'?(this.filter.q||this.filter.status?'请清除筛选后重试。':memLayer==='units'?'这一层还没有记忆单元。可点「＋ 新增内容」保存记忆，或从原文资料的证据提炼待核候选。':memLayer==='docs'?'这一层还没有原文资料。可点「＋ 新增内容」导入或上传资料。':'这一层暂时没有记录。')
    :'请检查筛选条件，或确认是否选对了记忆库与空间。';
  const listOnly=usesDrawer(this)&&!this.memDetailOpen&&!this.focusId;
  return readonlyTip+(page==='memory'?'<div class="row layer-line">'+layerNav+overviewHtml+'</div>':'')+layerNote+brainOverview+this.modulePanel(page)+pending+history+addCardPanel+(add?`<section hidden id="add">${card(page==='brain'?'设定长期目标':addPage==='docs'?'导入原文资料':'新增内容',add)}</section>`:'')+split(card(page==='brain'?'本空间目标、人格与主题卡':page==='memory'?'记忆库 · '+layerLabel:'',(docsLayer&&query.status==='grouped'?'<small>相同正文按内外来源分别归组，切到「原始文档」查看每份来源。</small>':'')+filter+`<div class="mem-grid">${list||empty('这里还没有符合条件的记录',emptyListTip)}</div><div class="row"><small>本页 ${rows.length} 条 / 本空间匹配 ${n} 条 · 第 ${index+1} 页（分页视图）</small><div class="actions">${index?btn('上一页','offset',{page:index-1}):''}${n>(index+1)*24?btn('下一页','offset',{page:index+1}):''}</div></div>`),'<div id="detail"></div>',listOnly);
};
Desk.prototype.renderReplayBody=async function(){
  const {id,action,due,signals,picks,risks}=await this.req('adaptive');
  const {batches,rows,awareness}=await this.req('preview');
  const hints=Object.entries(awareness).map(([k,items])=>items.length?'<div class="item stack"><b>'+({protected:'保护中',isolated:'尚无关系',fading:'接近触底',emotional:'强烈感受',open:'未闭合事项'})[k]+'</b><div class="actions">'+items.map(x=>detailButton(x.id,prose(x.claim,60))).join('')+'</div></div>':'').join('');
  const steps=picks.map(x=>`<div class="item"><b>${h(prose(x.claim))}</b><small>${x.conflict?'需要核实':x.goal?'与长期目标相关':x.feedback<0?'有负反馈':'按价值与低频探索选入'} · 价值 ${x.value.toFixed(2)}</small></div>`).join('');
  const impact=rows.map(x=>`<p>${h(STATUS_TEXT[x.prior])} → ${h(STATUS_TEXT[x.status])}　${x.from.toFixed(3)} → ${x.strength.toFixed(3)}</p>`).join('');
  return split(card('这次建议',`<h2>${h(action)}</h2><div class="tags">${badge('到期 '+due)}${badge('有效反馈 '+signals)}${badge('待复核 '+risks,!!risks)}</div>
    <p>${risks?'先提交证据核验，保留原始内容。':due?'本批会更新强度与状态。归档保留全部版本。':'只生成待核线索，不直接强化记忆。'}</p>`+
    (this.edit&&(picks.length||due)?btn('执行本次建议','adapt',{confirm:id},'primary'):'')+(impact?block('逐项试算',impact):''))+
    card('候选与理由',steps||empty('暂无可处理记录')),
    (hints?block('主动回想 · 忘却与保护抽样',hints):'')+card('批次账本',batches.map(r=>`<div class="item row">${h(translate(r.op))} · ${date(r.at)}${this.edit&&r.op==='replay'&&!batches.some(b=>b.op==='undo-replay'&&b.target===r.target)?btn('撤销此批','revert',{id:r.target}):''}</div>`).join('')||empty())+
    (this.info.lastAdaptive?jsonBlock('最近一次处理',this.info.lastAdaptive):''));
};
Desk.prototype.manualControls=function(x,current,reason){
  if(!this.edit||x.zone!=='memory'||x.extra?.stage)return '';
  const target={id:x.id,version:x.version,library:this.library,space:this.space};
  const undo=['manual-edit','manual-archive','manual-core','manual-create-core'].includes(reason)
    ?btn('撤销上次修改','manual',{...target,action:'undo'},'slim'):'';
  if(!current||x.conflict)return undo;
  const primary=Object.keys(kinds).slice(0,6).includes(x.kind);
  if(!primary&&!['goal','core','card'].includes(x.kind))return '';
  const archive=btn(x.source==='auto-fact'?'撤销自动记忆':'归档','manual',{...target,action:'archive'},'slim');
  const canEdit=x.truth!=='inference'&&!hasSecret(x.body);
  const fields=Object.entries(target).map(([key,v])=>hiddenValue(key,v)).join('');
  const editor=(action,label,button,value,open=false)=>block(label,
    `<form class="stack" data-op="manual">${fields}<input type="hidden" name="action" value="${action}">`+
    `<label>${action==='core'?'人格正文':'正文'}<textarea name="body" rows="5" maxlength="${action==='edit'&&x.kind==='goal'?500:4000}" required>${h(value)}</textarea></label>`+
    `<div class="form-error" role="alert" hidden></div><div>${submit(button)}</div></form>`,open);
  const edit=canEdit&&(primary||x.kind==='goal')?editor('edit','编辑正文','直接保存',x.body):'';
  const legacy=x.kind==='core'&&x.source==='legacy';
  const core=canEdit&&['fact','experience','goal','preference','core'].includes(x.kind)
    ?editor('core',legacy?'核准旧人格':x.kind==='core'?'修订人格核心':'设为人格核心',legacy?'核准此人格':'确认人格变更',x.body,legacy):'';
  return edit+core+`<div class="actions">${undo}${archive}</div>`;
};
Desk.prototype.saveManual=async function({action,id,version,body,library,space},formEl){
  version=Number(version);
  const d=this.currentDetail,rev=this.rev;
  if(!this.edit||library!==this.library||space!==this.space||action!=='undo'&&
    (d?.x?.id!==id||d.x.version!==version||d.library!==library||d.space!==space))throw Error('记录或空间已变化，请重新打开详情');
  if(this.followSession&&this.unboundHostSession)throw Error('当前对话尚未绑定记忆库，已禁止沿用旧会话写入；请切回已绑定对话或切换为手动浏览');
  if(this.manualPending)return this.notice('上次修改尚未完成',true);
  const core=action==='core',ask=core||action==='archive';
  const scope=(this.catalog.entries.find(e=>e.id===library)?.name||library)+' / '+this.info.name;
  if(ask&&!confirm(core?`确认将以下内容核准为 ${scope} 的人格核心？\n${prose(body,140)}`:
    `归档 ${scope} 的「${prose(d.x.claim,50)}」？依赖这条记录的内容将暂时失效，历史版本保留。`))return;
  if(!this.edit||rev!==this.rev||library!==this.library||space!==this.space)throw Error('当前库或空间已切换，已取消写入');
  this.manualPending=true;
  try{
    let result;
    try{
      result=await this.req('manual',{action,id,version,body,confirm:ask},{library,space});
      if(!result?.item?.id||!Number.isSafeInteger(result.item.version))throw Error('回执不完整');
    }catch(e){
      if(e.serverRejected||e.clientBlocked||e.authExpired||e.name==='AbortError')throw e;
      const message='未确认保存结果，请先刷新核对。系统未自动重发。';
      const err=formEl?.querySelector('.form-error');
      if(err){err.textContent=message;err.hidden=false}
      return this.notice(message,true);
    }
    if(rev!==this.rev||library!==this.library||space!==this.space)return;
    const {item,undoable}=result;
    const title={edit:'已保存',core:'人格已核准',archive:'已归档',undo:'已撤销修改'}[action];
    const actions=undoable?btn('撤销本次修改','manual',{action:'undo',id:item.id,version:item.version,library,space},'slim'):'';
    this.banner={tone:'ok',library,space,title,body:`${scope} · ${prose(item.claim,60)} · v${item.version}`,actions};
    if(this.page!=='atlas'&&this.currentDetail===d)this.focusId=this.selectedId=action==='core'?item.id:id;
    const ok=await this.refresh();
    if(library===this.library&&space===this.space)this.notice(ok?title:title+'，刷新失败，请重新读取',!ok);
  }finally{this.manualPending=false}
};
Desk.prototype.inspect=async function(id,scroll=true){
  const serial=this.serial=(this.serial||0)+1;
  const {rev,library,space}=this;
  const {x,current,versions,links,evidence,extraction,review,latest}=await this.req('detail',{id});
  if(this.serial!==serial||this.rev!==rev||this.library!==library||this.space!==space)return;
  this.selectedId=id;
  this.currentDetail={x,current,library,space};
  const panel=this.$('#detail');
  if(!panel)return;
  this.el.querySelectorAll('[data-record]').forEach(el=>el.classList.toggle('sel',el.dataset.record===id));
  const isPrimary=Object.keys(kinds).slice(0,6).includes(x.kind);
  const canCorrect=x.zone==='memory'&&isPrimary&&current&&!x.conflict&&x.status!=='pending';
  const canConfirm=x.zone==='memory'&&isPrimary&&x.status==='pending'&&!x.conflict;
  const choices=x.status==='archived'?[]:['archive'];
  if(x.kind==='knowledge'&&x.conflict&&x.zone!=='memory')choices.unshift('resolve');
  if(x.zone==='memory'&&['fact','experience','preference','goal','core'].includes(x.kind)&&current&&!x.conflict&&x.truth!=='inference')choices.unshift('core');
  if(canCorrect)choices.unshift('correct');
  else if(canConfirm)choices.unshift('confirm');
  if(current)choices.push('classify','protect');
  const latestVer=Array.isArray(versions)?versions.find(v=>v.version===x.version):null;
  const canUndoCard=x.kind==='card'&&!['archived','superseded'].includes(x.status)&&latestVer?.reason==='distill'&&(x.version===1||versions.some(v=>v.version===x.version-1));
  const libName=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
  const sourceLabel=x.source?prose(translate(x.source,x.source),80):'未记录来源';
  const comparable=['fact','preference','experience','lesson','knowledge','hypothesis','passage','card'].includes(x.kind);
  const canProbe=comparable&&current&&!x.conflict&&x.status!=='pending';
  const att=this.info?.attention||{context:true,goals:true,cards:true,preferences:true};
  const inboxScope=this._inboxData&&this._inboxData.library===this.library&&this._inboxData.space===this.space?this._inboxData.data:null;
  const inboxItem=review||(inboxScope?[...(inboxScope.memories||[]),...(inboxScope.cards||[])].find(it=>it.id===x.id&&it.version===x.version):null);
  const latestTraceRow=latest||(!review&&inboxScope?(inboxScope.traces||[]).flatMap(tr=>tr.rows||[]).find(r=>r.id===x.id&&r.version===x.version):null);
  const directReviewAction=this.edit&&inboxItem?.allowed?inboxItem.action:null;
  const fourStatesHtml=(isPrimary||x.kind==='card'||x.kind==='core')?renderFourStatesHtml(x,current,att,inboxItem,latestTraceRow):'';
  const conflictLinks=x.conflict?links.filter(l=>['待核','冲突'].includes(l.kind)).map(l=>{const peer=l.src===id?l.dst:l.src;return detailButton(peer,'核对旧记录 '+peer.slice(0,8))}).join(''):'';
  const stateBanner=x.conflict?`<div class="feedback-card warn"><b>存在冲突（待核，无法直接确认生效）</b><p>同主张已有其他有效记录，本条未自动替换旧记录。请先点「核对旧记录」查看原记录并在原记录提交更正，或将本条冲突记录归档。</p><div class="actions">${conflictLinks}${this.edit?btn('归档此冲突记录','openProposal',{kind:'archive'},'slim'):''}</div></div>`:
    x.status==='pending'?`<div class="feedback-card warn"><b>待核状态（暂不参与常规检索）</b><p>${x.kind==='card'?'该主题卡处于待核状态，暂不参与自动参考；核对下方完整依据后可原地核准此卡，或选择撤销提炼/归档。':'核对完整正文后，可在此确认生效。'}</p><div class="actions">${directReviewAction==='approve-card'?btn('原地核准此卡','inboxSingle',{id:x.id,version:x.version,action:'approve-card'},'slim primary'):''}${directReviewAction==='confirm'?btn('确认生效','inboxSingle',{id:x.id,version:x.version,action:'confirm'},'primary slim'):this.edit&&canConfirm&&!review?btn('去提交确认方案','openProposal',{kind:'confirm'},'slim primary'):''}</div></div>`:
    inboxItem&&inboxItem.action==='ratify'&&inboxItem.allowed!==false&&this.edit?`<div class="feedback-card warn"><b>历史审核记录（待主人追认）</b><p>${h(inboxItem.reason||'本条为历史 reviewer 审核，未绑定主人亲签；请核对当前完整正文后决定是否追认。')}</p><div class="actions">${btn('追认历史审核','inboxSingle',{id:x.id,version:x.version,action:'ratify'},'slim primary')}</div></div>`:
    !current?`<p class="note">该记录当前为「${h(STATUS_TEXT[x.status]||x.status)}」状态，仅保留历史追溯，不参与常规检索与自动参考。</p>`:'';
  const goalBodyLen=(x.body||'').length;
  const goalGuide=()=>{
    let reason='';
    if(x.status==='fixed')reason='当前为「保护」状态：记录已受保护保存，但自动参考仅检索「活跃」状态的长期目标，因此本条不会自动进入对话参考。如需自动参考，请在大脑页另建一条活跃目标。';
    else if(x.status!=='active'||!current||x.conflict)reason=`当前状态为「${h(STATUS_TEXT[x.status]||x.status)}」，仅保留记录，不参与自动参考。`;
    else if(x.extra?.stage)reason='此条为阶段性目标，不参与自动参考。';
    else if(goalBodyLen>360)reason=`正文长度为 ${goalBodyLen} 字（超过 360 字自动参考上限）：记录已完整保存，但不会自动进入对话参考。如需自动参考，建议精简至 360 字以内后另建新目标并归档本条。`;
    else if(!att.goals)reason='当前空间「长期目标参考」已暂停：本条已保存并可随时查看，但暂不会自动进入对话参考。如需恢复，请在大脑页开启「长期目标参考」。';
    else reason='本条满足活跃状态与 360 字长度条件，且「长期目标参考」已开启；仅在任务相关且位于最近 20 条活跃目标及预算范围内时可作为参考线索（已保存不等于已进入对话）。';
    return `<div class="note"><b>长期目标说明</b>：${reason} <b>不会创建定时任务或自动执行任务。</b></div>`;
  };
  const brainDetailGuide=x.kind==='goal'
    ?goalGuide()
    :x.kind==='preference'&&current&&!x.conflict&&x.status!=='pending'&&(!att.preferences||!att.context)
    ?`<div class="note"><b>偏好参考状态</b>：本条已保存并可随时手动查找或试查；因当前空间${!att.preferences?'「偏好参考」已暂停':'「相关记忆参考」总开关已关闭'}，暂不会自动进入对话参考。<div class="actions" style="margin-top:6px">${btn('前往大脑调整参考','page','brain','slim')}</div></div>`
    :x.kind==='core'
    ?`<div class="note"><b>人格核心说明</b>：${x.status==='fixed'&&x.source==='reviewer'&&current?'已核准，预算充足时可进入对话。':'当前尚未生效。'} 切换浏览库不会改变宿主会话绑定；无注入回执时不宣称本轮已采用。</div>`
    :x.kind==='card'
    ?`<div class="probe-box stack"><div class="row"><b>主题卡依据与有效性</b>${badge(current?'卡片有效':(STATUS_TEXT[x.status]||'已失效'),!current)}</div><small>${current?(att.context&&att.cards?'当前空间「相关记忆参考」与「主题卡参考」均开启，相关任务可参考此卡。':'当前空间「相关记忆参考」或「主题卡参考」已暂停，此卡暂不自动进入参考（记录保留）。'):'该主题卡当前未生效，不参与常规参考。'}${x.until?' · 有效至 '+date(x.until):''}${!canUndoCard&&x.status==='archived'?' · 该卡已撤销/归档，不再提供重复撤销。':''}</small>${evidence.length?`<div class="evidence-list">${evidence.map(r=>`<div class="evidence-item"><div class="row"><small>依据 v${r.version}${r.locator?' · '+h(r.locator):''}</small>${badge(r.current?'依据仍有效':'依据已变动或失效',!r.current)}</div>${r.body?`<p class="muted">${h(prose(r.body,120))}</p>`:''}<div class="actions">${detailButton(r.id,'查看原依据')}</div></div>`).join('')}</div>`:'<small>暂无记录的原文依据。</small>'}</div>`
    :'';
  const manual=this.manualControls(x,current,latestVer?.reason);
  const editQuickBtn=!this.edit?'':
    manual?(canUndoCard?btn('撤销提炼','undoCard',{id,version:x.version},'slim'):''):
    canCorrect?btn('记错了？提交更正','openProposal',{kind:'correct'},'slim'):
    canConfirm?btn('提交确认','openProposal',{kind:'confirm'},'slim'):
    x.kind==='card'?(canUndoCard?btn('撤销提炼','undoCard',{id,version:x.version},'slim'):'')+(choices.includes('archive')?btn('归档主题卡','openProposal',{kind:'archive'},'slim'):''):
    x.kind==='core'&&current&&!x.conflict?btn('提交人格修订提案','openProposal',{kind:'core'},'slim primary'):
    x.conflict||!choices.length?'':
    btn('操作与审核','openProposal',{kind:choices[0]},'slim');
  const probeQuery=safeQuery(x);
  const quickBar=`<div class="actions detail-actions">${canProbe?btn('试查这条记忆','openProbe',{id:x.id,version:x.version,q:probeQuery},'primary slim'):''}${comparable?btn('查看注入回执','checkReceipts',{id:x.id,version:x.version},'slim'):''}${editQuickBtn}</div>`;
  const probeBox=canProbe?`<section id="probe-box" class="probe-box stack" data-target-id="${h(x.id)}" data-target-version="${x.version}" hidden><div class="row"><b>试查：${h(prose(x.claim,42))}（v${x.version} · ${h(libName)} / ${h(this.info.name)}）</b><small>点「查找依据」才执行真实检索，不写入对话或回执</small></div><div class="probe-notice" hidden></div><form class="filter" data-op="probe"><input type="hidden" name="id" value="${h(x.id)}"><input type="hidden" name="version" value="${x.version}"><input type="hidden" name="library" value="${h(this.library)}"><input type="hidden" name="space" value="${h(this.space)}"><input name="q" required placeholder="可修改查询词后再点查找依据" aria-label="试查查询词" value="${h(probeQuery)}"><button class="primary slim">查找依据</button><div class="form-error" role="alert" hidden></div></form><div id="probe-result" aria-live="polite"></div></section>`:'';
  const receiptBox=comparable?`<div id="receipt-result" aria-live="polite"></div>`:'';
  const controls=this.edit&&choices.length?`<p class="muted proposal-hint">提交后会生成待审核方案，不会立即生效；须在「自主进化」审核队列批准后生效（批准后支持撤销）。</p>`+
    `<form class="stack" data-op="proposal"><input type="hidden" name="library" value="${h(this.library)}"><input type="hidden" name="space" value="${h(this.space)}"><input type="hidden" name="target" value="${h(id)}"><input type="hidden" name="version" value="${x.version}"><select name="kind">${choices.map(k=>opt(k,planNames[k],choices[0])).join('')}</select><textarea name="text" placeholder="填写更正后的完整正文、人格建议或分区编号"></textarea><div class="form-error" role="alert" hidden></div><div>${submit('生成审核方案')}</div></form>`+
    `<div class="actions">${x.zone==='memory'&&isPrimary&&current?btn('提炼主题卡','distill',{ids:[id]}):''}</div>`:'';
  const rawMaterial=hasSecret(x.body)?block('原始内容（含疑似敏感字段，已默认遮蔽）','<div class="body">'+h(redact(x.body))+'</div>'):
    technical(x.body)?block('按需查看原始材料','<div class="body">'+h(x.body)+'</div>'):'';
  const sameTrail=(this.traceTrail||[]).filter(t=>t.library===this.library&&t.space===this.space);
  const traceBar=sameTrail.length
    ?`<div class="trace-bar"><small>溯源导航（已深入 ${sameTrail.length} 步）</small><div class="actions">${btn('← 返回上一级（'+prose(sameTrail.at(-1).label,18)+'）','traceBack',{steps:1},'slim primary')}${sameTrail.length>1?btn('↩ 返回起点（'+prose(sameTrail[0].label,14)+' · '+titles[sameTrail[0].page][0]+'）','traceBack',{steps:sameTrail.length},'slim'):''}</div></div>`
    :'';
  const activeTrace=this.traceCtx&&this.traceCtx.targetId===x.id?this.traceCtx:null;
  const edgeLabelFor=evId=>{
    const l=links.find(e=>e.src===evId&&e.dst===x.id&&['提炼','包含','依据'].includes(e.kind));
    if(l?.kind==='提炼')return '沿「提炼」来自片段';
    if(l?.kind==='包含')return '沿「包含」来自原文';
    if(l?.kind==='依据')return '依据来源';
    return '引用来源';
  };
  let docTraceNote='';
  if(x.kind==='document'){
    const zoneLabel=x.zone==='external'?'外部原文':'内部会话原文';
    const isWithdrawn=x.status==='archived'&&['withdraw','withdraw-capture'].includes(latestVer?.reason);
    if(!current){
      docTraceNote=isWithdrawn
        ?`<div class="feedback-card warn"><b>该${zoneLabel}已撤回归档（v${x.version}）</b><p>本原文已不再作为可用依据，其派生的片段与结论均已失效。撤回不会物理删除历史留痕，归档资料也不可直接改写或一键恢复。</p></div>`
        :x.status==='archived'
        ?`<div class="feedback-card warn"><b>该${zoneLabel}已归档（v${x.version}）</b><p>本原文处于归档状态，不再作为可用依据，仅保留历史追溯。</p></div>`
        :`<div class="feedback-card warn"><b>该${zoneLabel}当前不可用（${h(STATUS_TEXT[x.status]||x.status)} · v${x.version}）</b><p>本原文当前未处于有效可用状态（并非已撤回），不作为有效依据使用。</p></div>`;
    }else if(activeTrace?.refVersion){
      if(Number(activeTrace.refVersion)===x.version){
        const locMatch=String(activeTrace.locator||'').match(/^(\d+)[–-](\d+)/);
        const s0=locMatch?Number(locMatch[1]):-1,s1=locMatch?Number(locMatch[2]):-1;
        const slice=(s0>=0&&s1>s0&&s1<=x.body.length)?x.body.slice(s0,s1):'';
        docTraceNote=slice
          ?`<div class="trace-quote"><b>已定位引用位置（引用 v${h(activeTrace.refVersion)} · 当前 v${x.version} · 位置 ${h(activeTrace.locator)} · 版本一致）</b><p>${h(prose(slice,240))}</p></div>`
          :`<div class="trace-quote"><b>版本一致（引用 v${h(activeTrace.refVersion)} · 当前 v${x.version}${activeTrace.locator?' · 位置 '+h(activeTrace.locator):''}）</b><small>当前原文即引用版本。</small></div>`;
      }else{
        const oldVer=versions.find(v=>v.version===Number(activeTrace.refVersion));
        docTraceNote=`<div class="feedback-card warn"><b>版本已更新：引用的是 v${h(activeTrace.refVersion)}，当前最新为 v${x.version}</b>${oldVer?.body?`<p>历史版本 v${h(activeTrace.refVersion)} 摘录（单版最多 800 字，未将旧位置套用到最新正文）：</p><div class="body">${h(prose(oldVer.body,320))}</div>`:`<p>历史版本 v${h(activeTrace.refVersion)} 不在最近 25 条版本记录中或无正文可核对；禁止用最新 v${x.version} 冒充旧版或套用旧位置，也不推断旧映射。</p>`}</div>`;
      }
    }
  }else if(x.kind==='passage'&&activeTrace?.refVersion){
    const refV=Number(activeTrace.refVersion);
    const upstreamVer=x.evidence?.[0]?.version;
    if(refV===x.version){
      docTraceNote=`<div class="trace-quote"><b>片段版本核对（引用 v${refV} · 当前 v${x.version} · 版本一致）</b>${upstreamVer?`<small>继续追溯将查看本片段 v${x.version} 所引用的原文 v${upstreamVer}。</small>`:''}</div>`;
    }else{
      const oldVer=versions.find(v=>v.version===refV);
      docTraceNote=`<div class="feedback-card warn"><b>片段版本已前进：结论引用 v${refV}，当前最新为 v${x.version}</b><p>${current?'该片段正文内容仍有效，版本因原文更新重定位而前进。':'该片段当前已失效。'}${upstreamVer?`继续点击下方「查看引用来源」将查看当前片段 v${x.version} 指向的原文 v${upstreamVer}（原 v${refV} 若指向更早版原文，前端不推断旧映射）。`:''}</p>${oldVer?.body?`<small>历史片段 v${refV} 摘录：${h(prose(oldVer.body,180))}</small>`:''}</div>`;
    }
  }
  const derivedLinks=(x.kind==='document'||x.kind==='passage')?links.filter(l=>l.src===x.id&&['包含','提炼'].includes(l.kind)).slice(0,12):[];
  const assocLinks=links.filter(l=>!['包含','提炼','依据','主语','宾语'].includes(l.kind)).slice(0,8);
  const traceCard=(evidence.length||x.kind==='document'||x.kind==='passage'||x.kind==='knowledge')
    ?`<div class="probe-box stack"><div class="row"><b>证据溯源与原文对照</b>${badge(current?'本条当前有效':(x.status==='archived'?'已撤回/归档（不可用）':'已失效/待核（不可用）'),!current)}</div>`+
      docTraceNote+
      (evidence.length?`<div class="evidence-list">${evidence.map(r=>{
        const excerpt=r.body?`<p class="muted">${h(prose(r.body,220))}${r.body.length>=320?'（仅展示前 320 字摘录）':''}</p>`:'<small>原版摘录不可核对（当前摘要未包含该版本正文）。</small>';
        return `<div class="evidence-item"><div class="row"><small>${h(edgeLabelFor(r.id))} · 引用 v${r.version}${r.locator?' · 位置 '+h(r.locator):''}</small>${badge(r.current?'依据仍有效':'依据已更新、失效或撤回',!r.current)}</div>${excerpt}<div class="actions">${btn('查看引用来源（v'+r.version+'）','traceTo',{id:r.id,refVersion:r.version,locator:r.locator||'',fromId:x.id,fromClaim:safeQuery(x),fromKind:x.kind},'slim primary')}</div></div>`;
      }).join('')}</div>`:(x.kind==='document'?'':'<small>该记录未附带上游原文依据。</small>'))+
      (derivedLinks.length?`<div><small>${!current?'⚠️ 原文/片段已失效或撤回，下方派生条目均不再作为可用依据：':x.kind==='document'?'沿「包含」切分的片段（最多展示 12 条）：':'沿「提炼」派生的结论（最多展示 12 条）：'}</small><div class="actions" style="margin-top:4px">${derivedLinks.map(l=>btn((l.kind==='包含'?'片段 ':'结论 ')+l.dst.slice(0,10),'traceTo',{id:l.dst,fromId:x.id,fromClaim:safeQuery(x),fromKind:x.kind},'slim')).join('')}</div></div>`:'')+
      (assocLinks.length?`<small>一般关联（非因果/非推导，共 ${assocLinks.length} 条）：${assocLinks.map(l=>h(edgeName(l.kind))).join('、')}</small>`:'')+
    `</div>`
    :'';
  const docUpdateBtn=this.edit&&x.kind==='document'&&x.zone==='external'&&current?btn('更新同来源资料','prefillDocUpdate',{id:x.id},'primary slim'):'';
  const evidenceBtn=this.edit&&current&&x.zone!=='memory'&&['passage','knowledge'].includes(x.kind)?btn('从证据提炼待核候选','evidenceCandidate',{id:x.id,version:x.version},'primary slim'):'';
  const rawOnlyNote=x.kind==='passage'&&x.zone!=='memory'?'<p class="note" data-testid="only-raw-note">只有相关原文：这条片段尚未形成可确认结论；可点「从证据提炼待核候选」由你补全表述并人工核准。</p>':'';
  const n=this.page==='atlas'&&this.g.nodes.find(n=>n.id===id);
  if(this.page==='atlas'){
    panel.hidden=!scroll&&!this.map.detail;
    this.$('#pulse-hud')?.classList?.toggle('shifted',!panel.hidden);
  }
  const drawer=usesDrawer(this);
  if(drawer){
    this.memDetailOpen=true;
    panel.closest?.('.inspector')?.classList.add('record-drawer');
    this.$('.split')?.classList?.remove('list-only');
  }
  const memHeaderBtns=drawer?`<div class="actions drawer-head">${btn('✦ 在 3D 星海中定位','jumpToAtlas',{id:x.id},'slim')}${btn('✕ 收起详情','closeMemDetail',{},'slim')}</div>`:'';
  panel.innerHTML=(this.page==='atlas'?btn('关闭详情','closeDetail',{},'closeDetail'):'')+card('',`${memHeaderBtns}${traceBar}<div class="row">${badge(kinds[x.kind])}${badge(x.conflict?'冲突待核':current?'有效依据':STATUS_TEXT[x.status]||'失效或待核',!current||x.conflict)}</div>${x.claim&&(x.kind!=='core'||x.claim.length<=40)&&!x.body.trim().startsWith(x.claim.trim())?`<h2 class="body">${h(prose(x.claim,180))}</h2>`:''}
    <small>第 ${x.version} 版 · ${h(translate(x.truth))} · 所属 ${h(libName)} / ${h(this.info.name)}<br>${date(x.at)} · ${h(translate(x.zone))} / ${h(sourceLabel)}</small>${fourStatesHtml}${this.edit&&review?.undoable?btn('撤销本次核准','inboxUndo',{id:x.id,version:x.version},'slim'):''}${review?.reason?`<small class="warn-txt">${h(review.reason)}</small>`:''}${stateBanner}<div class="body">${h(prose(x.body,['core','card'].includes(x.kind)?x.body.length:600))}</div>
    ${traceCard}${brainDetailGuide}${rawMaterial}${manual}${quickBar}${docUpdateBtn?`<div class="actions">${docUpdateBtn}</div>`:''}${evidenceBtn?`<div class="actions">${evidenceBtn}</div>`:''}${rawOnlyNote}${probeBox}${receiptBox}
    ${x.source==='auto-fact'&&current?'<small>从你的原话自动整理 · 依据撤回后失效，可在此撤销自动记忆。</small>':''}
    <details class="more-record"><summary>更多操作与依据</summary><div class="tags">${badge('强度 '+x.strength.toFixed(2))}${badge((x.source==='reviewer'||x.source==='operator')&&current?'来源自评 '+x.confidence.toFixed(2):'可信 '+x.confidence.toFixed(2))}${badge('使用 '+x.uses)}</div>
    ${n?`<p class="note">${h(n.basis)}<br>主区 ${h(this.g.regions.find(r=>r.key===n.regionKey)?.label)} · 交叉 ${h(n.cross.map(k=>this.g.regions.find(r=>r.key===k)?.label||k).join(' / ')||'无')}</p><div class="actions">${btn('设为起点','mapFrom',{id})}${btn('设为终点','mapTo',{id})}</div>`:''}
    ${this.edit&&x.kind==='document'&&current?'<div class="actions">'+btn('提交 DSH 提炼','extractAll',{id,version:x.version},'primary')+'<small>按段核对原文，可中断后重试。</small></div>':''}
    ${x.extra?.scope?jsonBlock('主体及时态、有效范围和否定依据',{主体:x.extra.subject,取值:x.extra.object,来源:sourceLabel,时态:x.extra.scope.tense,否定:x.extra.scope.negative,多值:x.extra.scope.multi,起始:x.extra.scope.start,截至:x.extra.scope.end}):''}
    ${x.extra?.fromEvidence?jsonBlock('证据上下文、时态与说话人（提炼候选保留）',{来源:x.extra.fromEvidence.title||x.extra.fromEvidence.id,原句:x.extra.fromEvidence.quote,上下文:x.extra.fromEvidence.context,时态:x.extra.fromEvidence.tense,说话人:x.extra.fromEvidence.speakerLabel||x.extra.fromEvidence.speaker,位置:x.extra.fromEvidence.locator,只有相关原文:x.extra.fromEvidence.onlyRaw}):''}
    ${extraction?jsonBlock('提炼依据与模型摘要（仅旁注）',extraction):''}
    ${evidence.length?jsonBlock('引用时的证据版本',evidence):''}${jsonBlock('原始结构与依据',x)}${jsonBlock('版本比较 · '+versions.length,versions)}${jsonBlock('关联记录 · '+links.length,links)}${this.detailTools(x,current)}${controls?`<details class="panel" id="proposal-box"><summary>操作与审核</summary>${controls}</details>`:''}</details>`);
  this.syncProposalForm(panel.querySelector('form[data-op="proposal"]'));
  if(drawer){
    panel.parentElement?.scrollTo?.(0,0);
    if(scroll)panel.querySelector('[data-act="closeMemDetail"]')?.focus?.({preventScroll:true});
    return;
  }
  if(scroll&&(id==='@core'||this.$('.shell').clientWidth<880))panel.scrollIntoView({behavior:'smooth',block:'nearest'});
};

function renderTurnReceipts(turns){
  if(!turns?.length)return '<small>暂无逐轮记录。升级前的对话不补记。</small>';
  const line=t=>'人格 '+(t.coreVersions?.length?'v'+h(t.coreVersions.join('、v'))+' · ':'')+h(t.core)+' · 动态线索 '+h(t.runtime)+' · 快照 '+h(t.snapshot);
  return '<details class="scope"><summary>最近一轮 · '+date(turns[0].at)+' · '+line(turns[0])+'</summary>'+
    '<p>仅核对宿主请求中的完整内容，不代表模型采纳。保留本空间最近 24 轮，不存正文。</p>'+
    turns.map(t=>'<p>'+date(t.at)+' · 会话 '+h(t.session)+'　'+line(t)+'<br><small>选中 '+(Object.entries(t.counts).map(([k,n])=>h(kinds[k]||k)+' × '+n).join('、')||'0 条')+
      (t.skipped?' · 动态跳过 '+t.skipped+' 条':'')+(t.disabled?.length?' · 本轮关闭 '+h(t.disabled.join('、')):'')+'</small></p>').join('')+'</details>';
}
