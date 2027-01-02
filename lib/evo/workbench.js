const STATUS_TEXT={fixed:'保护',archived:'归档',pending:'待核',superseded:'已更正',active:'活跃',deep:'深层'},STATUS_COLOR={};
const kinds={experience:'经历',fact:'事实',preference:'偏好',knowledge:'知识',lesson:'经验',hypothesis:'推断',goal:'目标',card:'主题卡',core:'人格核心',document:'原文',passage:'片段',entity:'实体'};
const titles={
  memory:['记忆库','默认全宽浏览记忆，点击后右侧按需展开原位详情与核验。','M3 5h7l2 2h9v12H3z M6 11h12M6 15h8'],
  recall:['召回','查看排序原因、历史依据与注入反馈。','M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0'],
  reflection:['自主进化','发现与反思、试验与成长验证、记忆回放三视图闭环。','M4 10a8 8 0 1 1 2 8M4 4v6h6M12 7v5l3 2'],
  replay:['回放','依据遗忘风险、长期目标和反馈决定下一步。','M4 4v16 M20 5L7 12l13 7z'],
  brain:['大脑中枢','默认鲸落意识洋流，可切神经突触；管理参考范围、已审核人格与当前关注。','M12 4v16M8 7a4 4 0 0 1 8 0M7 6a6 6 0 0 0-2 11 5 5 0 0 0 7 2 5 5 0 0 0 7-2A6 6 0 0 0 17 6'],
  diary:['潮汐日记','按发生日期回看本空间的经历投影与原始依据。','M5 3h15v18H5zM9 3v18M3 8h4M3 16h4M12 8h5M12 12h4'],
  docs:['源卷资料','分别保存内部原文与外部资料，按版本追踪切分片段与提炼结论。','M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3zM12 6v14'],
  atlas:['3D 星海','支持旋转星海与恒星旋绕系，沿证据脉络探索记忆与成长变化。','M7 6l10 5-9 7zM3 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0 M17 11a2 2 0 1 1 4 0 2 2 0 1 1-4 0 M4 18a2 2 0 1 1 4 0 2 2 0 1 1-4 0'],
  archive:['归档','保留触底记录、修正历史和原文版本。','M3 4h18v5H3zM5 9v11h14V9M9 13h6'],
  links:['连接','按来源、方向和证据检查关联。','M9 15l6-6M8 8l2-2a5 5 0 0 1 7 7l-2 2M16 16l-2 2a5 5 0 0 1-7-7l2-2'],
  spaces:['记忆空间','管理当前库的空间与单向只读授权。','M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5'],
  models:['模型','为每个空间指定可用模型和用途。','M3 9h18v10H3zM12 9V4M9 4h6M8 13v2M16 13v2'],
  resources:['设置中心','管理语义、空间授权、模型窗口与主动发话。','M3 6h18M3 12h18M3 18h18M9 4v4M16 10v4M7 16v4']
};
const div=(className,text='')=>Object.assign(document.createElement('div'),{className,textContent:text});
const clear=e=>e.replaceChildren();
const h=v=>String(v??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[k]);
const date=t=>new Date(t*1000).toLocaleString('zh-CN',{hour12:false});
const badge=(x,w=false)=>`<span class="badge ${w?'warn':''}">${h(x)}</span>`;
const opt=(id,label,sel)=>`<option value="${h(id)}" ${id===sel?'selected':''}>${h(label)}</option>`;
const btn=(label,act,data={},cls='')=>`<button type="button" class="${cls}" data-act="${act}" data-json="${h(JSON.stringify(data))}">${h(label)}</button>`;
const submit=title=>`<button class="primary">${h(title)}</button>`;
const block=(title,body,open=false)=>`<details class="panel" ${open?'open':''}><summary>${h(title)}</summary>${body}</details>`;
const card=(title,body)=>`<section class="card stack">${title?'<h2>'+h(title)+'</h2>':''}${body}</section>`;
const txt=(name,label,value='',type='text',required=true)=>`<label>${h(label)}<input type="${type}" name="${name}" value="${h(value)}" ${required?'required':''}></label>`;
const area=(name,label)=>`<label>${h(label)}<textarea name="${name}" required></textarea></label>`;
const form=(op,body,title)=>`<form class="stack" data-op="${op}">${body}<div>${submit(title)}</div></form>`;
const empty=(title='暂无记录',tip='')=>`<div class="empty"><b>${h(title)}</b>${h(tip)}</div>`;
const dump=x=>describe(x);
const tag=(s,k)=>`<span class="tagline">${h(k)} · ${h(s)}</span>`;
const usesDrawer=desk=>['memory','brain','docs','archive'].includes(desk.page)||desk.page==='reflection'&&desk.evoTab==='discover';
const split=(left,right,listOnly=false)=>`<div class="split${listOnly?' list-only':''}"><div class="stack">${left}</div><div class="stack inspector">${right}</div></div>`;
const local=(k,def)=>{try{return JSON.parse(localStorage.getItem(k))??def}catch{return def}};
const persist=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch{}};
const navGroups=[
  ['鲸落星海',['atlas','brain','memory','docs']],
  ['成长与设置',['reflection','resources']]
];
const HIDDEN_PAGES=new Set(['diary']);
const READ_OPS=new Set(['libraries','active-session','lookup','adaptive','summary','diary','list','detail','link-candidates','connections','graph-state','graph','search','preview','growth','review','review-inbox','review-undo-preview','evidence-preview','card-preview','persona','soul','soul-versions','archived','spaces','unit','providers','system','services','models','import-inbox','partitions','old-history','diary-history','diary-export','history-at','lineage','inventory','health']);
const themeLabels={starfield:'简洁模式',simple:'✦ 返回星海'};
const normalizeTheme=t=>(t==='simple'||t==='light')?'simple':'starfield';
class Desk{
  constructor(host,embedded){
    this.embedded=embedded;this.el=host.shadowRoot||host.attachShadow({mode:'open'});
    this.$=sel=>this.el.querySelector(sel);
    this.library=embedded?null:new URLSearchParams(location.search).get('library');this.views=new Map();
    this.space='default';this.page='atlas';this.filter={};this.map={};this.rev=0;
    this.banner=null;this.selectedId=null;this.focusId=null;this.currentDetail=null;this.memState=null;this.lastAttentionChange=null;this._pendingWrite=null;this._pendingWriteAuth=null;this._lastWriteOutcome=null;this._lastWriteDetail='';this._refreshStage='';this._lastLoadedPlans=null;
    this.traceTrail=[];this.traceCtx=null;this.focusPlanId=null;this._pendingDocPrefill=null;this._docUpdateSourceId=null;this._docUpdateLock=null;
    this._troubleCtx=null;this._returnFromTrouble=null;this._connCheck=null;this._lastSystem=null;this._lastSearchSnap=null;
    this.brainMode=local('hui.brainMode','strata');if(!['strata','synapse'].includes(this.brainMode))this.brainMode='strata';
    this.atlasMode=local('hui.atlasMode','galaxy');if(!['galaxy','orrery'].includes(this.atlasMode))this.atlasMode='galaxy';
    this.atlasSpin=local('hui.spin',true)&&!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;this.evoTab='discover';this.settingsTab='semantic';this.memDetailOpen=false;this.pulseTrace=null;
    this.followSession=!!embedded;this.hostSessionId=null;this.boundSessionId=null;this.boundTarget=null;this.pendingAutoSwitch=null;this.unboundHostSession=null;this._followTimer=0;this._followBusy=false;this._followSeq=0;this._followAbort=null;
    this.cardDraft=null;
    this.inboxTab='memories';this.inboxSel=new Set();this._inboxData=null;this._inboxResult=null;
    this._modal=null;this._modalReturnFocus=null;this._cardPreviewSeq=0;this._cardPreviewTimer=0;
    this.theme=normalizeTheme(local('hui.theme','starfield'));
    if(!embedded){
      const frag=location.hash.slice(1);
      if(/^[a-f0-9]{64}$/.test(frag)){
        sessionStorage.setItem('hui-review',frag);history.replaceState(null,'',location.pathname+location.search);
      }
      this.token=sessionStorage.getItem('hui-review')||'';
      const query=new URLSearchParams(location.search);
      const reqPage=query.get('page');
      this.page=Object.hasOwn(titles,reqPage)&&!HIDDEN_PAGES.has(reqPage)?reqPage:'atlas';
      this.space=query.get('space')||'default';
      this.embedded=query.get('embedded')==='1';
      try{const view=JSON.parse(query.get('view')||'{}');
        if(view&&typeof view==='object'&&!Array.isArray(view))this.map=view}catch{}
    }
    const navHtml=navGroups.map(([group,ids])=>`<div class="nav-group"><div class="nav-group-label">${group}</div>${ids.map(id=>{const [label,,path]=titles[id];return `<button aria-label="${label}" data-act="page" data-json="&quot;${id}&quot;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg><span class="nav-text">${label}</span>${id==='reflection'?'<span class="nav-pill" id="pending-cards" hidden></span>':''}</button>`}).join('')}</div>`).join('');
    this.el.innerHTML=`<style>${css}</style><div class="shell" data-theme="${this.theme}"><div class="topbar"><div class="bar"></div><div class="statstrip"></div></div><aside class="rail" id="hui-nav" hidden><div class="nav-wrap"><nav aria-label="主导航">${navHtml}</nav></div><footer><small>潮汐<br><span id="version"></span></small></footer></aside><div class="surface"><main></main></div></div><div id="hui-modal" class="modal-backdrop" hidden></div><div role="status" aria-live="polite" class="toast"></div>`;
    this.applyTheme();
    this.layoutNav();
    if(typeof ResizeObserver!=='undefined'){
      this.navObserver=new ResizeObserver(()=>this.layoutNav());
      this.navObserver.observe(host);
    }
    this._onKey=e=>{
      if(this._modal){this.modalKey(e);return}
      if(e.key!=='Escape')return;
      if(!this.wideNav&&this.navOpen){this.showNav(false);this.$('.fold')?.focus();return}
      const pop=this.$('.quick-create[open],.page-more[open],.mapfoot[open]');
      if(pop){pop.open=false;this.legendOpen=false;return}
      if(this.memDetailOpen&&usesDrawer(this)){this.action('closeMemDetail',{});return}
      if(this.page==='atlas'&&this.map.detail){this.action('closeDetail',{});return}
      if(this.page==='atlas'&&this.pulseTrace){this.action('closePulse',{});return}
    };
    this._onFocus=()=>{if(this.followSession)this.pollActiveSession(true)};
    if(typeof window!=='undefined'&&window.addEventListener){
      window.addEventListener('keydown',this._onKey);
      window.addEventListener('focus',this._onFocus);
    }
    if(typeof document!=='undefined'&&document.addEventListener)document.addEventListener('visibilitychange',this._onFocus);
    const modalEl=this.$('#hui-modal');
    if(modalEl){
      modalEl.onclick=e=>{
        if(e.target===modalEl){this.closeModal();return}
        const b=e.target.closest?.('[data-act]');if(!b)return;
        this.run(b,()=>this.action(b.dataset.act,JSON.parse(b.dataset.json||'{}'),b));
      };
      modalEl.onchange=e=>{
        if(e.target?.id==='hui-modal-check'){
          const okBtn=modalEl.querySelector?.('#hui-modal-confirm');
          if(okBtn)okBtn.disabled=!e.target.checked;
        }
      };
    }
    this.$('.shell').onclick=e=>{
      if(!this.wideNav&&this.navOpen&&!e.target.closest('.fold'))this.showNav(false);
      if(!e.target.closest('button,a,form,input,summary,select,textarea,#detail,.mapfoot,.record-drawer,#pulse-hud')){
        if(this.page==='atlas'&&this.map.detail&&!e.target.closest('canvas'))this.action('closeDetail',{});
        if(this.memDetailOpen&&usesDrawer(this))this.action('closeMemDetail',{});
        if(!e.target.closest('.mapfoot')&&this.$('.mapfoot[open]'))this.$('.mapfoot').open=false;
      }
      const menu=this.$('.quick-create[open],.page-more[open]');
      if(menu&&(!menu.contains(e.target)||e.target.closest('[data-act]')))menu.open=false;
      const b=e.target.closest('[data-act]');if(!b)return;
      this.run(b,()=>this.action(b.dataset.act,JSON.parse(b.dataset.json||'{}'),b));
    };
    this.$('.shell').onsubmit=e=>{
      e.preventDefault();const f=e.target;
      if(f.dataset.stale){this.notice('请先核对最新设置并刷新，当前草稿未提交。',true);return}
      const errEl=f.querySelector('.form-error');if(errEl){errEl.hidden=true;errEl.textContent=''}
      this.run(e.submitter,()=>this.submit(f.dataset.op,Object.fromEntries(new FormData(f)),f,e.submitter),f);
    };
    this.$('.shell').addEventListener?.('toggle',e=>{
      if(e.target.matches?.('.mapfoot')&&e.target.isConnected)this.legendOpen=e.target.open;
    },true);
    this.$('.shell').oninput=e=>{
      const field=e.target;
      if(field.form?.dataset?.op==='outreach')return this.updateOutreach(field.form);
      if(field.id==='card-picker-q'){
        clearTimeout(this._cardSearchTimer);
        this._cardSearchTimer=setTimeout(()=>this.loadCardCandidates?.(field.value),200);
        return;
      }
      if(field.name==='topic'&&field.form?.dataset?.op==='distill'){
        clearTimeout(this._cardPreviewTimer);
        this._cardPreviewTimer=setTimeout(()=>this.refreshCardPreview?.(),220);
        return;
      }
      if(!field.dataset.pick)return;
      const selected=field.matchesList?.find((x,i)=>x.claim+' · '+(i+1)===field.value);
      if(selected){field.dataset.selected=selected.id;return}
      delete field.dataset.selected;
      clearTimeout(this.autocomplete);
      this.autocomplete=setTimeout(async()=>{
        const value=field.value;
        try{
          const results=await this.req('lookup',{q:value,share:field.name==='ids'});
          if(!field.isConnected||value!==field.value)return;
          this.$('#'+field.dataset.pick).innerHTML=results.map((x,i)=>opt(x.claim+' · '+(i+1),kinds[x.kind]+' · 第 '+x.version+' 版')).join('');
          field.matchesList=results;
        }catch(e){if(e?.authExpired)this.recoverAuth(e)}
      },240);
    };
    this.$('.shell').onchange=e=>{
      if(e.target.hasAttribute?.('data-growth-limit')){e.target.form.requestSubmit();return}
      if(e.target.form?.dataset?.op==='outreach'){
        if(e.target.name==='recipient')this.updateRecipient(e.target.form);
        else this.savePreferences(e.target.form,e.target.name==='balanceGuard');
        return;
      }
      if(e.target.id==='library'){
        this.switchContext(e.target.value,null,{follow:false});return;
      }
      if(e.target.id==='space'){
        const nextSpace=e.target.value;
        const matchBound=!!(this.boundTarget&&this.boundTarget.library===this.library&&this.boundTarget.space===nextSpace);
        this.switchContext(this.library,nextSpace,{follow:matchBound&&this.followSession,sessionId:matchBound?this.boundTarget.sessionId:null,resetView:true});return;
      }
      if(e.target.id==='card-approve-check'){
        this.syncCardSubmitState?.();return;
      }
      if(e.target.classList?.contains('inbox-chk')){
        const key=e.target.dataset.key;
        if(key){
          if(e.target.checked)this.inboxSel.add(key);
          else this.inboxSel.delete(key);
          this.syncInboxBatchBar?.();
        }
        return;
      }
      if(e.target.name==='kind'&&e.target.closest('form[data-op="proposal"]'))this.syncProposalForm(e.target.closest('form'));
      const f=e.target.closest('form[data-op="attention"]');
      if(f){
        this.syncAttentionForm(f);
        if(this.info?.rev?.attention&&!f.inert&&!f.dataset.stale){
          f.inert=true;
          this.run(null,()=>this.submit('attention',Object.fromEntries(new FormData(f)),f),f).finally(()=>{f.inert=false});
        }
      }
      if(e.target.name==='lambda')this.curve();
    };
    this.refresh();
  }
  expireAuth(kind,msg){
    const pw=this._pendingWrite;
    this.edit=false;
    this.selectedId=null;this.focusId=null;this.currentDetail=null;this.memDetailOpen=false;this.pulseTrace=null;this.rows=[];this.lastAttentionChange=null;this._pendingWrite=null;
    this.traceTrail=[];this.traceCtx=null;this.focusPlanId=null;this._pendingDocPrefill=null;this._docUpdateSourceId=null;this._docUpdateLock=null;
    this._troubleCtx=null;this._returnFromTrouble=null;this._connCheck=null;this._lastSystem=null;this._lastSearchSnap=null;
    if(pw){
      this._pendingWriteAuth={...pw,authKind:kind,failedStage:this._refreshStage||'读取最新状态'};
      this._lastWriteOutcome=pw.uncertain?'uncertain_auth_expired':'readback_auth_expired';
    }else{
      this._pendingWriteAuth=null;
    }
    const postLabel=pw?.label||'';
    const stageTxt=this._refreshStage?`（在${this._refreshStage}时）`:'';
    this.banner=pw
      ?(pw.uncertain
        ?{tone:'warn',global:true,authExpiredBanner:'session',postWriteAuthExpired:true,uncertainWriteAuthExpired:true,postWriteLabel:postLabel,title:`${postLabel}结果未知，且${stageTxt}审核台会话已过期`,body:`${pw.knownSummary?pw.knownSummary+'。':''}原请求未收到确定响应，核实时会话已过期；切勿假定未写入，本次未自动重发写入；界面已撤销可写状态，请从终端重新打开审核台链接核对最新状态。`}
        :{tone:'warn',global:true,authExpiredBanner:'session',postWriteAuthExpired:true,postWriteLabel:postLabel,title:`${postLabel}请求已成功，但${stageTxt}审核台会话已过期`,body:`${pw.knownSummary?pw.knownSummary+'。':''}服务端已返回操作成功，本次未自动重发写入；界面已撤销可写状态，请从终端重新打开审核台链接核对最新状态。`})
      :{tone:'warn',global:true,authExpiredBanner:'session',title:'审核台会话已过期（已撤销可写状态）',body:(msg||'审核台会话已过期，请从终端重新打开')+'。请从终端重新打开审核台链接以恢复访问；本次操作未写入，未自动重试。'};
    this.syncAuthChrome();
    const err=Error(msg||'审核台会话已过期');
    err.authExpired=true;err.authKind='session';err.serverRejected=true;
    if(pw)err.postWriteAuthExpired=true;
    return err;
  }
  syncAuthChrome(){
    const bar=this.$('.bar'),strip=this.$('.statstrip');
    const modeText='会话已过期 · 只读';
    const hintText='审核台会话已过期 · 请从终端重新打开';
    if(bar){
      const pill=bar.querySelector?.('.mode-pill');
      if(pill){pill.className='mode-pill readonly';pill.textContent=modeText}
      else bar.innerHTML=`<div class="bar-group"><button type="button" class="fold" aria-label="导航" aria-controls="hui-nav" aria-expanded="${!!this.navOpen}" title="导航" data-act="fold">☰</button></div><div class="bar-group"><span class="mode-pill readonly">${modeText}</span>${btn(themeLabels[normalizeTheme(this.theme)],'theme',{},'slim')}${btn('刷新','refresh',{},'slim')}</div>`;
    }
    if(strip){
      const hint=strip.querySelector?.('.stat-hint');
      if(hint)hint.textContent=hintText;
      else strip.innerHTML=`<div class="stat-items"><span class="stat-chip warn"><i></i>会话已过期</span></div><span class="stat-hint">${hintText}</span>`;
    }
  }
  renderAuthBlocked(err){
    this.syncAuthChrome();
    const main=this.$('main');
    if(!main)return;
    const actions=`<p class="muted">请从终端重新打开独立审核台链接；关闭或刷新旧链接不会自动续期。</p>`;
    main.innerHTML=`<div class="stack">${this.bannerHtml()}${card('审核台会话已过期',`<p>${h(err?.message||'当前会话已过期')}</p>${actions}`)}</div>`;
  }
  async recoverAuth(err){
    this.syncAuthChrome();
    this.renderAuthBlocked(err);
    this.notice(err.message,true);
  }
  defaultSpace(library){
    return this.catalog?.entries?.find(x=>x.id===library)?.space||'default';
  }
  resetScopeState(){
    this.banner=null;this.selectedId=null;this.focusId=null;this.currentDetail=null;this.memState=null;this.memDetailOpen=false;this.pulseTrace=null;this.lastAttentionChange=null;this._pendingWrite=null;this._pendingWriteAuth=null;this._lastWriteOutcome=null;this._lastLoadedPlans=null;
    this.traceTrail=[];this.traceCtx=null;this.focusPlanId=null;this._pendingDocPrefill=null;this._docUpdateSourceId=null;this._docUpdateLock=null;
    this._troubleCtx=null;this._returnFromTrouble=null;this._connCheck=null;this._lastSystem=null;this._lastSearchSnap=null;
    this.rows=[];this.info=null;this.legacy=null;this.cardDraft=null;this.pendingAutoSwitch=null;this.memLayer='units';
    this.inboxSel=new Set();this._inboxData=null;this._inboxResult=null;this.closeModal?.();
    const pill=this.$('#pending-cards');if(pill)pill.hidden=true;
  }
  isEditingScope(){
    if(this.manualPending||this._pendingWrite)return true;
    const focused=this.$('main')?.querySelector?.('input:focus,textarea:focus,select:focus');
    return !!focused;
  }
  switchContext(library,space=null,{follow,sessionId=null,resetView=false}={}){
    if(this.catalog?.entries?.length&&!this.catalog.entries.some(x=>x.id===library))return false;
    if(this.library)this.views.set(this.library,{space:this.space,filter:this.filter,map:this.map});
    const saved=!resetView&&this.views.get(library);
    const nextSpace=space||(saved&&saved.space)||this.defaultSpace(library);
    this.library=library;
    this.space=nextSpace;
    this.filter=saved&&saved.space===nextSpace?{...(saved.filter||{})}:{};
    this.map=saved&&saved.space===nextSpace?{...(saved.map||{})}:{};
    if(follow!==undefined)this.followSession=!!follow;
    this.unboundHostSession=null;
    if(this.followSession&&sessionId){
      this.boundSessionId=String(sessionId);
      this.boundTarget={library,space:nextSpace,sessionId:String(sessionId)};
    }else{
      this.boundSessionId=null;
      if(!this.followSession)this.boundTarget=null;
    }
    this.resetScopeState();
    return this.refresh();
  }
  setHostSession(sessionId){
    const sid=typeof sessionId==='string'&&sessionId.trim()?sessionId.trim():null;
    if(!sid||sid===this.hostSessionId)return;
    this.hostSessionId=sid;
    this._followSeq=(this._followSeq||0)+1;
    this._followAbort?.abort();
    if(this.followSession)this.pollActiveSession(true);
  }
  applyActiveSession(active,{initial=false}={}){
    if(!active||!active.bound||!active.library){
      if(this.followSession&&(active?.source==='host'||this.hostSessionId)){
        this.boundSessionId=null;
        this.boundTarget=null;
        this.pendingAutoSwitch=null;
        this.unboundHostSession=active?.sessionId||this.hostSessionId||'unbound';
        const pill=this.$('.follow-pill');
        if(pill){
          pill.className='follow-pill manual';pill.dataset.act='toggleFollow';
          pill.textContent='○ 当前对话未绑定库（只读）';
        }
      }
      return false;
    }
    if(!this.catalog?.entries?.some(x=>x.id===active.library))return false;
    const nextSpace=active.space||this.defaultSpace(active.library);
    const sid=active.sessionId?String(active.sessionId):null;
    const nextTarget={library:active.library,space:nextSpace,sessionId:sid};
    this.unboundHostSession=null;
    if(!this.followSession){
      this.pendingAutoSwitch=nextTarget;
      return false;
    }
    if(initial){
      this.boundTarget=nextTarget;
      this.library=active.library;this.space=nextSpace;this.boundSessionId=sid;
      this.pendingAutoSwitch=null;
      return true;
    }
    if(this.library===active.library&&this.space===nextSpace){
      this.boundTarget=nextTarget;
      this.boundSessionId=sid;this.pendingAutoSwitch=null;
      return false;
    }
    if(this.isEditingScope()){
      this.pendingAutoSwitch=nextTarget;
      const pill=this.$('.follow-pill');
      if(pill){
        const libName=this.catalog.entries.find(e=>e.id===active.library)?.name||active.library;
        pill.className='follow-pill pending';pill.dataset.act='applyPendingFollow';
        pill.textContent=`◎ 对话已切至 ${libName}（点击跟随）`;
      }
      return false;
    }
    return this.switchContext(active.library,nextSpace,{follow:true,sessionId:sid});
  }
  startFollowLoop(){
    if(typeof clearInterval==='function')clearInterval(this._followTimer);
    if(!this.embedded||typeof setInterval!=='function')return;
    this._followTimer=setInterval(()=>{
      if(this.followSession&&!(typeof document!=='undefined'&&document.hidden))this.pollActiveSession(false);
    },2500);
    this._followTimer?.unref?.();
  }
  async pollActiveSession(force=false){
    if(!this.catalog||(!this.followSession&&!force)||(!force&&this._followBusy))return;
    const seq=(this._followSeq=(this._followSeq||0)+1);
    this._followAbort?.abort();
    const ctrl=new AbortController();
    this._followAbort=ctrl;
    this._followBusy=true;
    const askedSessionId=this.hostSessionId||null;
    try{
      const payload={op:'active-session',embedded:this.embedded};
      if(askedSessionId)payload.sessionId=askedSessionId;
      const res=await fetch('/hui-memory/evo',{method:'POST',headers:{'Content-Type':'application/json','x-hui-review':this.token||''},
        body:JSON.stringify(payload),signal:ctrl.signal});
      if(seq!==this._followSeq||askedSessionId!==(this.hostSessionId||null))return;
      if(!res.ok)return;
      const active=await res.json();
      if(seq!==this._followSeq||askedSessionId!==(this.hostSessionId||null))return;
      if(active?.epoch&&this.catalog.epoch&&active.epoch!==this.catalog.epoch){
        this.catalog=null;return this.refresh();
      }
      await this.applyActiveSession(active);
    }catch{}finally{
      if(seq===this._followSeq){this._followBusy=false;this._followAbort=null}
    }
  }
  async req(op,args={},opts={}){
    const rev=this.rev,library=opts.library??this.library,space=opts.space??this.space;
    if(opts.library&&opts.library!==this.library||opts.space&&opts.space!==this.space)throw new DOMException('已切换','AbortError');
    if(!READ_OPS.has(op)&&this.followSession){
      if(this.unboundHostSession){const err=Error('当前对话尚未绑定记忆库，已禁止沿用旧会话写入；请切回已绑定对话或切换为手动浏览');err.clientBlocked=true;err.serverRejected=true;throw err}
      if(this.hostSessionId&&(!this.boundSessionId||!this.boundTarget||this.boundTarget.library!==library||this.boundTarget.space!==space)){
        const err=Error('当前对话会话与目标库或空间不一致，已阻止写入');err.clientBlocked=true;err.serverRejected=true;throw err;
      }
    }
    const useSession=this.followSession&&this.boundSessionId&&this.boundTarget?.library===library&&this.boundTarget?.space===space&&!['libraries','active-session','maintain'].includes(op)?this.boundSessionId:undefined;
    const payload={op,library,epoch:this.catalog?.epoch,args:{...args,space},embedded:this.embedded};
    if(useSession)payload.sessionId=useSession;
    else if((op==='libraries'||op==='active-session')&&this.hostSessionId)payload.sessionId=this.hostSessionId;
    const res=await fetch('/hui-memory/evo',{method:'POST',headers:{'Content-Type':'application/json','x-hui-review':this.token||''},
      body:JSON.stringify(payload),signal:this.abort.signal});
    let data={},badBody=false;
    try{data=await res.json()}catch(je){
      if(je?.name==='AbortError')throw je;
      badBody=true;data={error:'未收到完整结果，请刷新核对后再决定是否重试（HTTP '+res.status+' 响应正文无法解析）'};
    }
    if(this.rev!==rev||(!['libraries','active-session'].includes(op)&&(this.library!==library||this.space!==space)))throw new DOMException('已切换','AbortError');
    if(!badBody&&res.status===403&&/会话已过期/.test(data?.error||''))throw this.expireAuth('session',data.error);
    if(!res.ok){
      const err=Error(data?.error||'请求失败（HTTP '+res.status+'）');
      if(res.status>=400&&res.status<500&&!badBody)err.serverRejected=true;
      err.status=res.status;
      if(res.status===409&&data?.latest?.cfg&&['config','attention'].includes(op)){
        const latest=data.latest;
        err.configConflict=true;
        if(op==='attention')this.lastAttentionChange=null;
        const changes=op==='attention'?describeAttentionState(latest.attention)
          :args.global?describeResState(latest.cfg.resources)
          :Object.entries(latest.cfg).flatMap(([group,values])=>Object.entries(values)
            .filter(([k,v])=>this.info?.cfg?.[group]?.[k]!==v)
            .map(([k,v])=>(this.info?.groups?.[group]?.[k]?.[3]||k)+' '+v)).join('、');
        err.message='其他窗口已更改设置，本次未写入。'+(changes?'当前生效的设置包含'+changes+'。':'')+'请核对后刷新。';
      }
      if(badBody)err.badBody=true;
      throw err;
    }
    if(badBody){
      const err=Error(data.error);
      err.status=res.status;err.badBody=true;
      throw err;
    }
    return data;
  }
  notice(text,err=false){
    const el=this.$('.toast');if(!el)return;el.classList.toggle('error',err);el.textContent=text;
    clearTimeout(this.timer);this.timer=setTimeout(()=>el.textContent='',err?9000:3800);
  }
  async run(b,fn,formEl=null){
    if(b)b.disabled=true;
    try{await fn()}catch(e){
      if(e.name==='AbortError')return;
      if(e.authExpired){
        await this.recoverAuth(e);
        return;
      }
      const errEl=formEl?.querySelector?.('.form-error');
      if(errEl){
        if(e.configConflict){
          if(formEl.dataset)formEl.dataset.stale='1';
          errEl.textContent=e.message+' 已保留本页草稿。';
          errEl.insertAdjacentHTML?.('beforeend',btn('放弃草稿并刷新','refresh',{},'slim'));
        }else errEl.textContent='提交未完成：'+e.message+'。已保留您输入的内容，修改后可重新提交。';
        errEl.hidden=false;
      }
      this.notice(e.message,true);
    }finally{if(b)b.disabled=false}
  }
  bannerHtml(){
    const b=this.banner;
    if(!b||(!b.global&&(b.library!==this.library||b.space!==this.space)))return '';
    return `<section class="feedback-card ${h(b.tone||'ok')}" role="status" aria-live="polite"><div class="row"><b>${h(b.title)}</b>${btn('关闭提示','dismissBanner',{},'slim ghost')}</div><p>${h(b.body)}</p>${b.actions?`<div class="actions">${b.actions}</div>`:''}</section>`;
  }
  syncProposalForm(f){
    if(!f)return;
    const kind=f.elements.kind?.value,area=f.elements.text,hint=f.parentElement?.querySelector('.proposal-hint');
    const guides={
      correct:['更正正文：请填写更正后的完整正文。提交后进入待审核队列，批准后生效。','填写更正后的完整正文（必填）',false],
      confirm:['确认待核记忆：仅确认当前已有内容生效，不会修改正文。','确认操作无需填写新正文',true],
      archive:['归档记录：归档后不再参与常规检索，原历史版本仍保留。','可选填归档说明',false],
      classify:['调整分区：请填写目标分区名称。','填写目标分区名称',false],
      protect:['设为保护：降低遗忘衰减并防止被自动覆盖；注：长期目标设为保护后将不再参与自动参考。','可选填保护理由',false],
      core:['变更人格核心：人工审核后纳入人格核心。','填写人格建议说明',false],
      resolve:['采信资料主张：解决资料冲突并保留历史依据。','可选填采信说明',false]
    };
    const [msg,ph,dis]=guides[kind]||['提交后将生成待审核方案，批准后生效。','填写说明',false];
    if(hint)hint.textContent=msg;
    if(area){area.placeholder=ph;area.disabled=dis;if(dis)area.value=''}
  }
  applyTheme(){
    const norm=normalizeTheme(this.theme);
    this.theme=norm;
    this.$('.shell')?.setAttribute?.('data-theme',norm);
    this.el?.host?.setAttribute?.('data-theme',norm);
    const b=this.$('[data-act="theme"]');if(b)b.textContent=themeLabels[norm];
    if(this.page==='brain')this.startBrainCanvas?.();
  }
  openModal({title,bodyHtml,confirmLabel='确认执行',cancelLabel='取消',requireCheckLabel='',onConfirm}){
    const host=this.$('#hui-modal');
    this._modalReturnFocus=this.el?.activeElement||document?.activeElement||null;
    const {library,space,rev}=this;
    this._modal={title,requireCheck:!!requireCheckLabel,onConfirm:()=>{
      if(this.library!==library||this.space!==space||this.rev!==rev)throw Error('页面或库已切换，请重新核对');
      return onConfirm?.();
    }};
    if(!host)return;
    const checkRow=requireCheckLabel
      ?`<label class="modal-check"><input type="checkbox" id="hui-modal-check"><span>${h(requireCheckLabel)}</span></label>`
      :'';
    host.innerHTML=`<div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="hui-modal-title"><div class="row"><h2 id="hui-modal-title">${h(title)}</h2><button type="button" class="slim ghost" data-act="modalCancel" aria-label="关闭弹窗">✕</button></div><div class="modal-body stack">${bodyHtml}</div>${checkRow}<div class="actions modal-actions"><button type="button" id="hui-modal-confirm" class="primary" data-act="modalConfirm"${requireCheckLabel?' disabled':''}>${h(confirmLabel)}</button><button type="button" data-act="modalCancel">${h(cancelLabel)}</button></div></div>`;
    host.hidden=false;this.$('.shell').inert=true;
    const first=host.querySelector?.(requireCheckLabel?'#hui-modal-check':'#hui-modal-confirm');
    first?.focus?.();
  }
  closeModal(){
    const ret=this._modalReturnFocus;
    this._modal=null;this._modalReturnFocus=null;
    const host=this.$('#hui-modal');
    if(host){host.hidden=true;host.innerHTML='';this.$('.shell').inert=false}
    if(ret&&typeof ret.focus==='function'&&ret.isConnected!==false)try{ret.focus()}catch{}
  }
  modalKey(e){
    if(e.key==='Escape'){e.preventDefault?.();this.closeModal();return true}
    if(e.key==='Tab'){
      const host=this.$('#hui-modal');
      const items=[...(host?.querySelectorAll?.('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')||[])];
      if(items.length){
        const cur=this.el?.activeElement||document?.activeElement;
        const idx=items.indexOf(cur);
        if(e.shiftKey&&(idx<=0)){e.preventDefault?.();items.at(-1).focus();return true}
        if(!e.shiftKey&&(idx<0||idx>=items.length-1)){e.preventDefault?.();items[0].focus();return true}
      }
    }
    return false;
  }
  layoutNav(){
    const wide=this.$('.shell').clientWidth>860;
    if(wide===this.wideNav)return;
    this.wideNav=wide;
    this.showNav(wide&&!local('hui.fold',true));
  }
  showNav(open){
    this.navOpen=open;
    this.$('.shell').classList.toggle('compact',this.wideNav&&!open);
    const rail=this.$('.rail');
    rail.hidden=!this.wideNav&&!open;
    this.$('.fold')?.setAttribute('aria-expanded',String(open));
    if(!this.wideNav&&open)(rail.querySelector('button.sel')||rail.querySelector('button'))?.focus();
  }
  dispose(keepToast=false){
    if(this.cardDraft?.replace)this.cardDraft=null;
    this.stopBrainCanvas?.();
    this.release?.();this.release=null;this.abort?.abort();this.rev++;
    clearTimeout(this._cardPreviewTimer);
    if(!keepToast){
      this.navObserver?.disconnect();
      if(typeof clearInterval==='function')clearInterval(this._followTimer);
      this._followTimer=0;
      this._followAbort?.abort();this._followAbort=null;
      clearTimeout(this._cardSearchTimer);
      this.closeModal?.();
      clearTimeout(this.timer);this.$('.toast').textContent='';
      if(this._onKey&&typeof window!=='undefined'&&window.removeEventListener)window.removeEventListener('keydown',this._onKey);
      if(this._onFocus&&typeof window!=='undefined'&&window.removeEventListener)window.removeEventListener('focus',this._onFocus);
      if(this._onFocus&&typeof document!=='undefined'&&document.removeEventListener)document.removeEventListener('visibilitychange',this._onFocus);
    }
  }
  async refresh(opts={}){
    this.dispose(true);this.abort=new AbortController();
    this._docUpdateLock=null;this._docUpdateSourceId=null;
    const rev=this.rev,page=this.page,main=this.$('main'),[title]=titles[page];
    const activeRail=['archive','recall','links'].includes(page)?'memory':page==='replay'?'reflection':['spaces','models'].includes(page)?'resources':page;
    this.el.querySelectorAll('nav button').forEach(b=>b.classList.toggle('sel',JSON.parse(b.dataset.json)===activeRail));
    this.$('.shell')?.classList?.toggle('in-settings',page==='resources'||page==='spaces'||page==='models');
    main.innerHTML=empty('正在读取空间…');
    let prevReadback=null;
    try{
      this._refreshStage='读取库目录';
      if(!this.catalog){
        this.catalog=await this.req('libraries');
        if(this.followSession&&this.catalog.active?.bound){
          this.applyActiveSession(this.catalog.active,{initial:true});
        }
        if(!this.catalog.entries.some(x=>x.id===this.library)){
          this.library=this.catalog.entries[0].id;
          this.space=this.catalog.entries[0].space||'default';
        }else if(this.embedded&&this.space==='default'&&this.defaultSpace(this.library)!=='default'&&!this.views.has(this.library)){
          this.space=this.defaultSpace(this.library);
        }
        this.startFollowLoop();
      }
      this._refreshStage='读取空间摘要';
      const info=await this.req('summary');
      if(rev!==this.rev)return false;
      this.info=info;this.space=info.id;this.edit=info.operator;
      if(this._pendingWrite?.kind==='attention'&&this._pendingWrite.library===this.library&&this._pendingWrite.space===info.id&&info.attention){
        const pw=this._pendingWrite,actual=info.attention;
        if(!sameAttention(actual,pw.written)||pw.isRestore||pw.written.rev&&pw.written.rev!==info.rev?.attention)this.lastAttentionChange=null;
        else if(pw.before&&describeAttentionDiff(pw.before,actual).length)this.lastAttentionChange={library:this.library,space:info.id,before:pw.before,after:{...actual},rev:pw.written.rev};
      }
      if(this.edit&&this.banner?.authExpiredBanner){
        const wasPostWrite=!!this.banner.postWriteAuthExpired;
        const wasUncertain=!!this.banner.uncertainWriteAuthExpired;
        const pLabel=this.banner.postWriteLabel||'先前操作';
        this.banner={tone:'ok',global:true,title:'管理授权已恢复（当前可写）',body:wasUncertain?`新权限已由服务端确认生效。此前「${pLabel}」未收到确定响应，请先核对队列与目标记录当前状态后再决定下一步，勿直接重发。`:wasPostWrite?`新权限已由服务端确认生效。此前「${pLabel}」请求已返回成功，请核对当前最新状态后再决定是否需要调整。`:'新权限已由服务端确认生效。上一次因授权失效未完成的提交未自动重发，请自行决定是否重新提交。'};
      }
      this.$('#version').textContent=info.version||'';
      const totalCount=info.counts.reduce((n,x)=>n+x.n,0);
      const pill=this.$('#pending-cards');
      if(pill){
        pill.hidden=!info.cardPending;
        pill.textContent=String(info.cardPending||0);
        pill.title='待核主题卡 '+pill.textContent;
      }
      const pendingCount=info.counts.filter(x=>x.status==='pending'&&(!info.cardPending||x.kind!=='card')).reduce((n,x)=>n+x.n,0);
      if(!this.embedded){
        const query=new URLSearchParams({page,library:this.library,space:this.space});
        if(page==='atlas')query.set('view',JSON.stringify(this.map));
        history.replaceState(null,'',location.pathname+'?'+query);
      }
      const modeClass=this.edit?'mode-pill':'mode-pill readonly';
      const modeText=this.edit?(this.embedded?'桌面工作台 · 可写':'独立审核台 · 可写'):'只读浏览';
      const online=!!info.cfg?.resources?.online;
      const keepSec=info.cfg?.resources?.keep??300;
      const defaultSpace=this.catalog.entries.find(e=>e.id===this.library)?.space;
      const targetName=info.spaces.find(s=>s.id===defaultSpace)?.name||defaultSpace||'默认空间';
      const pulseQ=h(this.pulseTrace?.q||'');
      const followPill=(this.catalog.entries.length>1||this.embedded)?(this.followSession
        ?(this.unboundHostSession
          ?`<button type="button" class="follow-pill manual" data-act="toggleFollow" title="当前对话未绑定记忆库，写入已暂停（点击切为手动浏览）">○ 当前对话未绑定库（只读）</button>`
          :this.pendingAutoSwitch
          ?`<button type="button" class="follow-pill pending" data-act="applyPendingFollow">◎ 切至当前对话库</button>`
          :`<button type="button" class="follow-pill active" data-act="toggleFollow" title="${this.boundTarget?'已实时跟随当前对话绑定的库与空间（点击切回手动浏览）':'已开启实时跟随，等待检测到已绑定记忆库的对话'}">◎ 跟随对话</button>`)
        :`<button type="button" class="follow-pill manual" data-act="toggleFollow" title="当前为手动浏览，点击恢复实时跟随当前对话">○ 手动浏览 · 恢复跟随</button>`):'';
      this.$('.bar').innerHTML=`<div class="bar-group"><button type="button" class="fold" aria-label="导航" aria-controls="hui-nav" aria-expanded="${!!this.navOpen}" title="导航" data-act="fold">☰</button><span class="ctx-select"><span class="barhint">库</span><select id="library" aria-label="记忆库">${this.catalog.entries.map(s=>opt(s.id,s.name,this.library)).join('')}</select></span><span class="ctx-select"><span class="barhint">空间</span><select id="space" aria-label="记忆空间">${info.spaces.map(s=>opt(s.id,s.name,info.id)).join('')}</select></span>${followPill}${this.catalog.create?`<details class="quick-create"><summary aria-label="新建会话" title="新建会话">＋</summary><div>${btn("在此库新建会话","newChat",{},"slim")}<small>绑定到本库的「${h(targetName)}」，已有对话不变。</small></div></details>`:''}</div><form class="top-pulse-form" data-op="topPulse"><input name="q" value="${pulseQ}" placeholder="输入一句，向 3D 星海发射脉冲追踪…" aria-label="星海脉冲追踪"><button type="submit" class="primary slim">✦ 发射脉冲</button></form><div class="bar-group"><span class="${modeClass}">${modeText}</span>${btn(themeLabels[normalizeTheme(this.theme)],'theme',{},'slim')}${btn('刷新','refresh',{},'slim')}</div>`;
      const dbPath=typeof info.db==='string'?info.db:'';
      const envTag=info.env?.label
        ?`<details class="env-chip"><summary class="stat-chip"><i></i>${h(info.env.label)} · 查看路径</summary><div class="env-path-pop"><code>${h(info.env.path||dbPath)}</code></div></details>`
        :dbPath
        ?`<details class="env-chip"><summary class="stat-chip"><i></i>当前数据库路径</summary><div class="env-path-pop"><code>${h(dbPath)}</code><small>请核对路径后再执行写入</small></div></details>`
        :`<span class="stat-chip muted"><i></i>环境待核验</span>`;
      const chips=[
        envTag,
        info.paused?`<span class="stat-chip warn"><i></i>反思已暂停</span>`:`<span class="stat-chip gold"><i></i>${({disabled:'自主成长已暂停',offline:'未连接后台',busy:'对话中 · 后台让路',working:'后台整理中',ready:'空闲就绪',waiting:'等待空闲与可用资源'})[info.idleState]||'等待空闲'}</span>`,
        info.cardPending?`<button type="button" class="stat-chip warn stat-chip-btn" data-act="openInbox" data-json="{&quot;tab&quot;:&quot;cards&quot;}"><i></i><b class="warn-txt">待核主题卡 ${info.cardPending}</b></button>`:'',
        pendingCount?`<button type="button" class="stat-chip warn stat-chip-btn" data-act="openInbox" data-json="{}" title="打开待你过目收件箱"><i></i><b class="warn-txt">本空间待核 ${pendingCount}</b></button>`:'',
        `<span class="stat-chip"><i></i>本空间 <b>${totalCount.toLocaleString('zh-CN')}</b> 条</span>`,
        `<span class="stat-chip ${online?'':'muted'}"><i></i>${online?'语义检索已启用（配置保留 '+keepSec+'s）':'语义检索已关闭'}</span>`,
        !info.paused&&!info.idleState?`<span class="stat-chip"><i></i>反思未暂停</span>`:''
      ].filter(Boolean).join('');
      this.$('.statstrip').innerHTML=`<div class="stat-items">${chips}</div>`;
      main.classList?.toggle('is-atlas',page==='atlas');
      main.classList?.toggle('is-settings',page==='resources'||page==='spaces'||page==='models');
      this._refreshStage='读取页面数据';
      this._lastLoadedPlans=null;
      const content=await this.render(page);
      if(rev!==this.rev)return false;
      if((this._pendingWrite?.kind==='plan_uncertain'||this._pendingWriteAuth?.kind==='plan_uncertain')&&!Array.isArray(this._lastLoadedPlans)){
        this._refreshStage='读取审核队列';
        const revData=await this.req('review');
        if(rev!==this.rev)return false;
        this._lastLoadedPlans=revData.plans||[];
      }
      const libName=this.catalog?.entries?.find(e=>e.id===this.library)?.name||this.library;
      let settledOutcome=null,settledDetail='';
      if(this._pendingWrite){
        const pw=this._pendingWrite;
        if(pw.library===this.library&&pw.space===info.id){
          if(pw.kind==='attention'&&info.attention){
            const actual=info.attention,stateDesc=describeAttentionState(actual);
            if(!sameAttention(actual,pw.written)||pw.written.rev&&pw.written.rev!==info.rev?.attention){
              this.lastAttentionChange=null;settledOutcome='concurrent_drift';
              this.banner={tone:'warn',library:this.library,space:info.id,title:'提交后回读发现设置已再次变化，已按最新值展示',body:`其他窗口在保存与刷新之间又修改了设置。当前服务端最新生效：${stateDesc}。已撤下失效的恢复按钮，未自动重发。`};
            }else if(pw.isRestore){
              this.lastAttentionChange=null;settledOutcome='restored';
              const diffLines=describeAttentionDiff(pw.before,actual);
              this.banner={tone:'ok',library:this.library,space:info.id,title:`已恢复 ${libName} / ${info.name} 的参考范围（回读已核实）`,body:(diffLines.length?diffLines.join('；')+'。':'')+'当前生效：'+stateDesc+'。原记录均保留，可随时手动查找。',actions:btn('去记忆库核实偏好','gotoPrefs',{},'slim')};
            }else{
              const diffLines=describeAttentionDiff(pw.before,actual);
              if(pw.before&&diffLines.length){
                this.lastAttentionChange={library:this.library,space:info.id,before:pw.before,after:{...actual},rev:pw.written.rev};
                settledOutcome='verified';
                this.banner={tone:'ok',library:this.library,space:info.id,title:`已保存 ${libName} / ${info.name} 的参考范围（回读已核实）`,body:diffLines.join('；')+'。当前生效：'+stateDesc+'。原记录仍保留，可手动查找。',actions:btn('恢复上一组设置','restoreAttention',{},'slim primary')+btn('去记忆库核实偏好','gotoPrefs',{},'slim')};
              }else{
                settledOutcome='unchanged';
                this.banner={tone:'ok',library:this.library,space:info.id,title:`参考范围已核实（${libName} / ${info.name}，无变更）`,body:'当前生效：'+stateDesc+'。'};
              }
            }
          }else if(pw.kind==='plan'){
            const p=pw.plan,plans=this._lastLoadedPlans;
            const expectedState={approve:'done',undo:'undone',reject:'rejected'}[pw.op];
            const latestPlan=Array.isArray(plans)?plans.find(x=>x.id===p?.id):null;
            this.focusPlanId=p?.id||null;
            if(Array.isArray(plans)&&!latestPlan){
              settledOutcome='plan_out_of_range';
              this.banner={tone:'warn',library:this.library,space:info.id,title:`${pw.label}请求已成功，但该方案不在当前最近 80 条列表中`,body:`${pw.knownSummary}。当前审核列表仅返回最近 80 条方案，未能直接核对最新状态，未自动重发。`,actions:p?.target?btn('核对目标记录','inspectPlanTarget',{id:p.target},'slim'):''};
            }else if(latestPlan&&latestPlan.state!==expectedState){
              settledOutcome='concurrent_plan_drift';
              const curLabel=labels[latestPlan.state]||latestPlan.state;
              this.banner={tone:'warn',library:this.library,space:info.id,title:`您的${pw.label}请求已成功，但最新队列显示该方案当前已变更为「${curLabel}」`,body:`另一窗口或在读取前已对该方案做了后续处理（当前最新状态：${curLabel}）。已按最新队列状态展示，不再引导撤销或重复操作。`,actions:btn('核对目标记录','inspectPlanTarget',{id:latestPlan.target},'slim')};
            }else{
              settledOutcome=pw.op;
              if(pw.op==='approve'){
                if(p?.kind==='correct'&&p.result?.id){
                  this.banner={tone:'ok',library:this.library,space:info.id,title:`审核已通过，更正已执行（新记录 ${p.result.id.slice(0,8)} · v${p.result.version}）`,body:`原记录（${p.target.slice(0,8)}）已标为「已更正」，已生成新记录。当前仅确认已执行，尚无执行后的效果证据；如无后续修改可点击该方案旁的「撤销执行」。`,actions:btn('查看更正后的新记录','inspectPlanTarget',{id:p.result.id},'slim primary')+btn('查看被替代的原记录','inspectPlanTarget',{id:p.target},'slim')};
                }else if(p?.kind==='tune'){
                  const pos=p.result?.position!=null?'排名第 '+p.result.position:'未进入前排';
                  const sc=p.result?.score!=null?' · 得分 '+p.result.score.toFixed(3):'';
                  this.banner={tone:'ok',library:this.library,space:info.id,title:'排序权重调整已执行（队列已核实）',body:`排序参数已从 ${p.preview?.before} 调整为 ${p.preview?.after}（对照评估：${pos}${sc}）。当前仅确认已执行，尚无后续真实任务效果证据。`,actions:btn('核对目标记录','inspectPlanTarget',{id:p.target},'slim')};
                }else{
                  const targetBtn=p?.result?.id?btn('核对执行后记录','inspectPlanTarget',{id:p.result.id},'slim primary'):p?.target?btn('核对目标记录','inspectPlanTarget',{id:p.target},'slim'):'';
                  this.banner={tone:'ok',library:this.library,space:info.id,title:'审核已通过，修改已执行（队列已核实）',body:'已收到执行成功结果并核实队列状态。目前尚无执行后的效果证据；如无后续修改可点击对应方案旁的「撤销执行」。',actions:targetBtn};
                }
              }else if(pw.op==='undo'){
                const desc=p?.kind==='correct'?'原记录已恢复，更正产生的新记录已归档':p?.kind==='tune'?`排序权重已还原至 ${p.preview?.before}`:'已按原版本恢复';
                this.banner={tone:'ok',library:this.library,space:info.id,title:'已撤销执行（队列已核实）',body:`${desc}，相关操作已留痕。`,actions:p?.target?btn('查看恢复后的原记录','inspectPlanTarget',{id:p.target},'slim primary'):''};
              }else if(pw.op==='reject'){
                this.banner={tone:'ok',library:this.library,space:info.id,title:'已驳回该审核方案',body:'未对任何记忆或参数执行写入，方案已标记为「已驳回」。'};
              }
            }
          }else if(pw.kind==='plan_uncertain'){
            const p=pw.plan,plans=this._lastLoadedPlans;
            const latestPlan=Array.isArray(plans)?plans.find(x=>x.id===p?.id):null;
            this.focusPlanId=p?.id||null;
            if(latestPlan){
              const st=labels[latestPlan.state]||latestPlan.state;
              settledOutcome='uncertain_confirmed';
              settledDetail=st;
              const newRecBtn=latestPlan.result?.id&&latestPlan.result.id!==latestPlan.target?btn('查看更正后的新记录','inspectPlanTarget',{id:latestPlan.result.id},'slim primary'):'';
              const targetBtn=latestPlan.target?btn('核对目标记录','inspectPlanTarget',{id:latestPlan.target},'slim'):'';
              this.banner={tone:'warn',library:this.library,space:info.id,
                title:`${pw.label}原响应未达，已核实当前状态为「${st}」`,
                body:`原始写入响应未到达（${pw.errorMsg||'网络或上游异常'}），但只读核实显示该方案当前状态为「${st}」（未自动重发写入）。${latestPlan.state==='done'&&latestPlan.kind==='correct'&&latestPlan.result?.id?`已生成新记录 ${latestPlan.result.id.slice(0,8)} v${latestPlan.result.version}，请核对新旧记录。`:'请按当前队列实际状态决定下一步。'}`,
                actions:newRecBtn+targetBtn};
            }else{
              settledOutcome='uncertain_out_of_range';
              this.banner={tone:'warn',library:this.library,space:info.id,
                title:`${pw.label}结果未知（方案不在当前最近 80 条列表中）`,
                body:`未收到确定响应（${pw.errorMsg||'网络或上游异常'}），且当前审核列表仅返回最近 80 条方案，未能确认该方案状态（未自动重发写入）。请先核对目标记录最新状态后再决定下一步。`,
                actions:(p?.target?btn('核对目标记录','inspectPlanTarget',{id:p.target},'slim primary'):'')+btn('重新读取队列','refresh',{},'slim')};
            }
          }else if(pw.kind==='docs'||pw.kind==='withdraw-document'){
            settledOutcome=pw.op;
            if(pw.banner)this.banner=pw.banner;
          }else if(pw.kind==='config'){
            const r=info.cfg?.resources;
            if(pw.global&&r&&pw.written&&!sameResources(r,pw.written)){
              settledOutcome='concurrent_config_drift';
              this.banner={tone:'warn',library:this.library,space:info.id,
                title:`${pw.label}已保存，但回读发现当前设置已再次变化`,
                body:`您刚才保存的结果为：${describeResState(pw.written)}；但随后回读时服务端当前最新生效为：${describeResState(r)}（另一窗口在保存与刷新之间又修改了设置）。已按最新值展示，未自动重发。`};
            }else if(pw.rev&&pw.rev!==info.rev?.[pw.global?'global':'config']){
              settledOutcome='concurrent_config_drift';
              this.banner={tone:'warn',library:this.library,space:info.id,title:'已保存，随后又有配置更新',body:'已展示最新设置，请核对本次更改是否仍生效。'};
            }else if(pw.global&&r){
              settledOutcome=pw.op;
              this.banner={tone:'ok',library:this.library,space:info.id,
                title:`${pw.label}已生效（作用于本物理库「${libName}」全部空间，回读已核实）`,
                body:`当前实际生效：${describeResState(r)}（常规语义等待 ${h(r.queryTimeout)}ms 与批量 8 固定不可调）。`};
            }else{
              settledOutcome=pw.op;
              this.banner={tone:'ok',library:this.library,space:info.id,title:`${pw.label}已保存并回读核实`,body:`新参数已在 ${libName} / ${info.name} 生效。`};
            }
          }else if(pw.kind==='config_uncertain'){
            settledOutcome='config_uncertain_checked';
            const r=info.cfg?.resources;
            this.banner={tone:'warn',library:this.library,space:info.id,
              title:`${pw.label}结果未确认（已只读核对当前实际设置）`,
              body:`原写入响应未到达（${pw.errorMsg||'网络或服务端异常'}），可能已保存也可能未保存；切勿盲目重复提交。当前服务端实际生效：${r?describeResState(r):'请查看下方参数'}（本次仅只读核对，未自动重发）。`};
          }else if(pw.kind==='vectors'){
            settledOutcome=pw.op;
            const vNow=this._lastSystem?.vectors;
            const covTxt=vNow?`当前空间覆盖已回读：可用 ${vNow.count} / ${vNow.total} 条，待建 ${vNow.missing} 条。`:'请查看下方最新覆盖统计。';
            this.banner={tone:'ok',library:this.library,space:info.id,
              title:`${pw.label}已完成（仅当前空间「${info.name}」）`,
              body:`${pw.knownSummary}。${covTxt}不会自动打开语义开关或重跑先前查询。`};
          }else if(pw.kind==='vectors_uncertain'){
            settledOutcome='vectors_uncertain_checked';
            const vNow=this._lastSystem?.vectors;
            const covTxt=vNow?`当前空间覆盖：可用 ${vNow.count} / ${vNow.total} 条，待建 ${vNow.missing} 条。`:'请查看下方最新覆盖统计。';
            this.banner={tone:'warn',library:this.library,space:info.id,
              title:`${pw.label}结果未确认（已只读核对当前覆盖）`,
              body:`原响应未到达（${pw.errorMsg||'网络或服务端异常'}），切勿重复执行补齐或重建。${covTxt}（本次仅只读核对，未自动重发）。`};
          }
        }
      }else if(this._pendingWriteAuth){
        const pwa=this._pendingWriteAuth;
        this.lastAttentionChange=null;
        const sameScope=pwa.library===this.library&&pwa.space===info.id;
        let verifyNote='';
        if(pwa.uncertain){
          if(sameScope&&Array.isArray(this._lastLoadedPlans)){
            const lp=this._lastLoadedPlans.find(x=>x.id===pwa.plan?.id);
            if(lp){
              const st=labels[lp.state]||lp.state;
              settledOutcome='uncertain_auth_confirmed';settledDetail=st;
              this.banner={tone:'warn',global:true,authExpiredBanner:pwa.authKind,postWriteAuthExpired:true,uncertainWriteAuthExpired:true,postWriteLabel:pwa.label,
                title:`${pwa.label}原响应未达，会话已过期（已核实：当前为「${st}」）`,
                body:`原请求未收到确定响应，${pwa.failedStage}时会话已过期，已撤销可写状态且未自动重发写入。已核实该方案当前状态为「${st}」。请从终端重新打开审核台链接后再操作。`};
            }else{
              settledOutcome='uncertain_auth_expired';
              this.banner={tone:'warn',global:true,authExpiredBanner:pwa.authKind,postWriteAuthExpired:true,uncertainWriteAuthExpired:true,postWriteLabel:pwa.label,
                title:`${pwa.label}结果未知，会话已过期`,
                body:`原请求未收到确定响应，${pwa.failedStage}时会话已过期，已撤销可写状态且未自动重发写入。当前列表仅返回最近 80 条方案，未能确认该方案状态，切勿假定未写入；请从终端重新打开审核台链接核对。`};
            }
          }else{
            settledOutcome='uncertain_auth_expired';
            const scopeNote=sameScope?'暂无法在当前页直接核实该方案状态。':'因原操作空间与当前空间不同，暂无法核实原空间最新状态。';
            this.banner={tone:'warn',global:true,authExpiredBanner:pwa.authKind,postWriteAuthExpired:true,uncertainWriteAuthExpired:true,postWriteLabel:pwa.label,
              title:`${pwa.label}结果未知，会话已过期`,
              body:`原请求未收到确定响应，${pwa.failedStage}时会话已过期，已撤销可写状态且未自动重发写入。${scopeNote}切勿假定未写入，请从终端重新打开审核台链接核对。`};
          }
        }else{
          settledOutcome='readback_auth_expired';
          if(sameScope){
            if(pwa.kind==='attention'&&info.attention)verifyNote=`已核实当前实际生效设置：${describeAttentionState(info.attention)}。`;
            else if(pwa.kind==='config'&&pwa.global&&info.cfg?.resources){
              const r=info.cfg.resources;
              verifyNote=`已核实当前物理库实际生效：语义查询 ${r.online?'已开启':'已关闭'}、保留 ${r.keep} 秒、窗口 ${r.context}、预留 ${r.reserve}。`;
            }else if(pwa.kind==='vectors'&&this._lastSystem?.vectors){
              const vNow=this._lastSystem.vectors;
              verifyNote=`已核实当前空间向量覆盖：可用 ${vNow.count} / ${vNow.total} 条，待建 ${vNow.missing} 条。`;
            }else if(pwa.kind==='plan'&&Array.isArray(this._lastLoadedPlans)){
              const lp=this._lastLoadedPlans.find(x=>x.id===pwa.plan?.id);
              verifyNote=lp?`已核实该方案当前状态为「${labels[lp.state]||lp.state}」。`:'当前列表仅返回最近 80 条方案，未在其中找到该方案。';
            }else{
              verifyNote='页面已刷新展示最新状态。';
            }
          }else{
            verifyNote='因原操作空间与当前空间不同，暂无法核实原空间最新状态。';
          }
          this.banner={tone:'warn',global:true,authExpiredBanner:pwa.authKind,postWriteAuthExpired:true,postWriteLabel:pwa.label,
            title:`${pwa.label}请求已成功，但${pwa.failedStage}时会话已过期`,
            body:`${pwa.knownSummary?pwa.knownSummary+'。':''}本次未自动重发写入。${verifyNote}如需继续修改请从终端重新打开审核台链接。`};
        }
      }else if(this.banner?.readbackFailed){
        prevReadback=this.banner;
        if(prevReadback.library===this.library&&prevReadback.space===info.id){
          if(prevReadback.writeKind==='attention'&&info.attention){
            const stateDesc=describeAttentionState(info.attention);
            const matched=prevReadback.written&&sameAttention(info.attention,prevReadback.written);
            this.banner={tone:'ok',library:this.library,space:info.id,
              title:matched?'已重新读取并核实最新参考范围':'已刷新当前参考范围',
              body:`当前服务端实际生效：${stateDesc}。本次仅重新读取，未自动重新写入。`};
          }else if(prevReadback.uncertain){
            const lp=Array.isArray(this._lastLoadedPlans)&&prevReadback.planId?this._lastLoadedPlans.find(x=>x.id===prevReadback.planId):null;
            this.banner={tone:lp?'ok':'warn',library:this.library,space:info.id,
              title:lp?`已核实当前方案状态为「${labels[lp.state]||lp.state}」（未自动重发）`:`已重新读取最新队列（${prevReadback.writeLabel||'先前操作'}未重发）`,
              body:lp?`经只读核实，该方案当前最新状态为「${labels[lp.state]||lp.state}」，本次仅重新读取，未自动重发写入。`:'已刷新服务端最新数据，未在最近 80 条列表中找到原方案，本次仅重新读取，未自动重发写入。'};
          }else{
            this.banner={tone:'ok',library:this.library,space:info.id,title:`已重新读取最新状态（${prevReadback.writeLabel||'先前操作'}未重发）`,body:`${prevReadback.knownSummary?prevReadback.knownSummary+'。':''}页面已刷新为服务端最新数据，本次仅重新读取，未自动重新写入。`};
          }
        }else{
          this.banner=null;
        }
      }
      const primaryAdd=this.edit&&['memory','docs','brain'].includes(page)
        ?(page==='brain'
          ?`<div class="actions">${btn('＋ 提炼主题卡','addCard',{},'primary')}${btn('＋ 设定目标','add',{},'')}</div>`
          :btn(({memory:'＋ 记录记忆',docs:'＋ 导入资料'})[page],'add',{},'primary'))
        :'';
      const subActions=(['memory','archive','recall','links'].includes(page)&&page!=='memory'?btn('返回记忆列表','page','memory','slim'):'');
      const extras=(page==='memory'?btn('召回与评价','page','recall','slim')+btn('关联图谱','page','links','slim'):'')+
        (this.info.groups[page]&&!['resources','atlas'].includes(page)?btn('参数与试算','settings',{},'slim'):'');
      const more=extras?`<details class="page-more"><summary>更多</summary><div class="actions">${extras}</div></details>`:'';
      main.innerHTML=`<header><div class="head-title"><div><h1>${title}</h1></div><div class="actions">${primaryAdd}${more}</div></div>${subActions?`<div class="actions head-sub">${subActions}</div>`:''}</header><div class="stack">${this.bannerHtml()}${this.options()}${content}</div>`;
      this.curve();
      this.syncAttentionForm?.(this.$('form[data-op="attention"]'));
      if(page==='brain')this.startBrainCanvas?.();
      if(page==='docs'&&this._pendingDocPrefill&&this.edit){
        const pf=this._pendingDocPrefill;this._pendingDocPrefill=null;
        this.applyDocPrefill?.(pf);
      }
      if(page==='reflection'&&this.focusPlanId){
        const cardEl=this.$('#plan-'+this.focusPlanId);
        if(cardEl)cardEl.scrollIntoView?.({behavior:'smooth',block:'nearest'});
      }
      if(page==='atlas'){
        this._refreshStage='读取星图与详情';
        await this.showMap();
      }else if(this.$('#detail')){
        if(usesDrawer(this)){
          const targetId=this.focusId||(this.memDetailOpen&&this.rows?.find(r=>r.id===this.selectedId)?.id)||null;
          this.focusId=null;
          if(targetId){
            this.memDetailOpen=true;
            this.$('.split')?.classList?.remove('list-only');
            this._refreshStage='读取记录详情';
            await this.inspect(targetId,false);
          }else{
            this.memDetailOpen=false;
            this.$('.split')?.classList?.add('list-only');
          }
        }else{
          const targetId=this.focusId||(this.rows?.length?(this.rows.find(r=>r.id===this.selectedId)?.id||this.rows[0].id):null);
          this.focusId=null;
          if(targetId){
            this._refreshStage='读取记录详情';
            await this.inspect(targetId,false);
          }else{
            this.$('#detail').innerHTML=card('记录详情',empty('从列表中选择一条记录'));
          }
        }
      }
      if(rev!==this.rev)return false;
      this._refreshStage='';
      if(this._pendingWrite)this._pendingWrite=null;
      if(this._pendingWriteAuth)this._pendingWriteAuth=null;
      if(settledOutcome!==null){
        this._lastWriteOutcome=settledOutcome;
        this._lastWriteDetail=settledDetail;
      }
      if(this._returnFromTrouble&&this._returnFromTrouble.library===this.library&&this._returnFromTrouble.space===this.space){
        const rt=this._returnFromTrouble;
        if(page===rt.fromPage&&page!=='recall'){
          const box=this.$('#probe-box');
          if(box&&(!rt.targetId||box.dataset.targetId===rt.targetId)){
            box.hidden=false;
            const inp=box.querySelector?.('input[name="q"]');
            if(inp)inp.value=rt.qMasked?'':(rt.q||'');
            const noticeEl=box.querySelector?.('.probe-notice');
            if(noticeEl){
              const curVer=this.currentDetail?.x?.id===rt.targetId?this.currentDetail.x.version:null;
              const verChanged=curVer!=null&&rt.targetVersion!=null&&Number(curVer)!==Number(rt.targetVersion);
              const prevDesc=rt.prevStats?.degraded?'上次语义未完成（已降级）':rt.prevStats?.targetSemanticHit?'上次本条靠语义命中':'上次本条未出现语义命中';
              const qMsg=rt.qMasked
                ?'原查询含疑似敏感字段，为防明文回填已留空，请手动重新输入后点击下方「查找依据」。'
                :`原查询：${h(prose(rt.q||'',60))} · ${prevDesc}（共 ${rt.prevStats?.hitsCount??0} 条）。请点击下方「查找依据」手动复查。`;
              const verMsg=verChanged?`<p class="warn-line">提示：该记录已从排查时的 v${h(rt.targetVersion)} 更新为 v${curVer}，本次查找将按新版本独立展示，不与旧版本结果直接对照。</p>`:'';
              noticeEl.innerHTML=`<div class="probe-verdict muted-box"><b>已回到原位置（未自动重新查找）</b><p class="muted">${qMsg}</p>${verMsg}</div>`;
              noticeEl.hidden=false;
            }
            box.scrollIntoView?.({behavior:'smooth',block:'nearest'});
          }
        }else if(page==='recall'&&rt.fromPage==='recall'){
          const f=this.$('form[data-op="search"]');
          const inp=f?.elements?.q||f?.querySelector?.('input[name="q"]');
          if(inp)inp.value=rt.qMasked?'':(rt.q||'');
          const hitsEl=this.$('#hits');
          if(hitsEl){
            const prevDesc=rt.prevStats?.degraded?'上次语义未完成（已降级）':rt.prevStats?.anySemanticHit?'上次已有语义命中':'上次未出现语义命中';
            const qMsg=rt.qMasked
              ?'原查询含疑似敏感字段，为防明文回填已留空，请手动重新输入后点击「混合检索」。'
              :`原查询：${h(prose(rt.q||'',60))} · ${prevDesc}（共 ${rt.prevStats?.hitsCount??0} 条）。点击上方「混合检索」手动验证是否已恢复语义命中。`;
            hitsEl.innerHTML=`<div class="probe-verdict muted-box"><b>已回到原问题（未自动重新查找）</b><p class="muted">${qMsg}</p></div>`;
          }
        }
      }
      if(page==='memory'&&this.memState?.library===this.library&&this.memState?.space===this.space&&this.memState.scroll){
        this.$('.surface').scrollTop=this.memState.scroll;this.memState.scroll=0;
      }
      return true;
    }catch(e){
      if(rev!==this.rev)return false;
      const pw=this._pendingWrite;this._pendingWrite=null;
      const failedStage=this._refreshStage||'读取页面数据';this._refreshStage='';
      if(e.authExpired){
        this._pendingWriteAuth=null;
        this.renderAuthBlocked(e);
        if(!e.postWriteAuthExpired)this.notice(e.message,true);
        return false;
      }
      if(pw){
        if(pw.kind==='attention')this.lastAttentionChange=null;
        if(pw.uncertain){
          this._lastWriteOutcome='uncertain_probe_failed';
          this._lastWriteDetail='';
          this.banner={tone:'warn',readbackFailed:true,uncertain:true,planId:pw.plan?.id||'',writeKind:pw.kind,writeLabel:pw.label,knownSummary:pw.knownSummary||'',library:pw.library,space:pw.space,
            title:`${pw.label}结果未知，且${failedStage}失败（未自动重发）`,
            body:`原${pw.label}请求未收到确定响应（${pw.errorMsg||'网络或上游异常'}），随后在「${failedStage}」步骤核实状态亦失败（${e.message}），结果仍未知，未自动重发写入；请点击「重试核实」仅重新读取最新状态。`,
            actions:btn('重试核实','refresh',{},'slim primary')};
        }else{
          this._lastWriteOutcome='readback_failed';
          this._lastWriteDetail='';
          const detailOnly=failedStage==='读取记录详情';
          this.banner={tone:'warn',readbackFailed:true,writeKind:pw.kind,writeLabel:pw.label,knownSummary:pw.knownSummary||'',library:pw.library,space:pw.space,written:pw.written,
            title:`${pw.label}请求已成功，但${failedStage}失败（${detailOnly?'详情暂不可读':'尚未核实最新页面'}）`,
            body:`${pw.knownSummary?pw.knownSummary+'。':''}在「${failedStage}」步骤出错（${e.message}），本次未自动重发写入；请点击「重试核实」仅重新读取最新状态。`,
            actions:btn('重试核实','refresh',{},'slim primary')};
        }
        main.innerHTML=`<div class="stack">${this.bannerHtml()}${empty(`${failedStage}失败（未自动重发）`,e.message)+btn('重试核实','refresh')}</div>`;
        return false;
      }
      if(this._pendingWriteAuth){
        const pwa=this._pendingWriteAuth;this._pendingWriteAuth=null;
        this._lastWriteOutcome=pwa.uncertain?'uncertain_auth_expired':'readback_auth_expired';
        main.innerHTML=`<div class="stack">${this.bannerHtml()}${empty(`${failedStage}失败（未自动重发）`,e.message)+btn('重试读取','refresh')}</div>`;
        return false;
      }
      if(prevReadback){
        this.banner=prevReadback;
        main.innerHTML=`<div class="stack">${this.bannerHtml()}${empty(`${failedStage}失败（未自动重发）`,e.message)+btn('重试核实','refresh')}</div>`;
        return false;
      }
      main.innerHTML=empty('读取失败',e.message)+btn('重试','refresh');
      return false;
    }
  }
  options(){
    const fields=this.info.groups[this.page];if(!fields)return '';
    const values=this.info.cfg[this.page];
    if(this.page==='resources'){
      const libName=this.catalog?.entries?.find(e=>e.id===this.library)?.name||this.library;
      const fixedItems=[];
      const editItems=[];
      for(const [k,[d,min,max,name,desc]] of Object.entries(fields)){
        if(min===max){
          fixedItems.push(`<div class="fixed-param"><b>${h(name)}：${h(values[k])}（固定不可调）</b><small>${h(desc)}${k==='queryTimeout'?'；冷载连接可在降级后于请求超时内继续完成装载':''}</small><input type="hidden" name="${k}" value="${h(values[k])}"></div>`);
        }else if(k==='online'){
          editItems.push(`<label>${h(name)}<select name="online" ${this.edit?'':'disabled'}>${opt('0','关闭（0 · 仅词面、时间与关系检索）',String(values[k]))}${opt('1','开启（1 · 允许调用本机固定版本 BGE-M3）',String(values[k]))}</select><small>默认 0（关闭） · 作用于物理库「${h(libName)}」内全部空间</small></label>`);
        }else{
          const extra=k==='keep'?'（范围 0–3600 秒）':k==='context'||k==='reserve'?`（范围 ${min}–${max}；须满足 召回总预算 ${this.info.cfg?.recall?.tokens??1600} + 预留 ≤ 窗口）`:`（范围 ${min}–${max}）`;
          editItems.push(`<label>${h(name)}<input type="number" step="${Number.isInteger(d)?1:'any'}" name="${k}" min="${min}" max="${max}" value="${values[k]}" ${this.edit?'required':'disabled'}><small>默认 ${d} · ${h(desc)}${extra}</small></label>`);
        }
      }
      return `<details class="panel" id="settings" hidden><summary>${titles[this.page][0]}参数（作用于物理库「${h(libName)}」全部空间）</summary><form data-op="config" class="stack"><div class="scope"><p><b>作用范围：当前物理库「${h(libName)}」内的全部空间。</b>保存或撤销后将自动回读服务端实际值；校验不通过时保留您的输入，不会部分写入。</p></div><div class="fixed-grid">${fixedItems.join('')}</div><div class="formgrid">${editItems.join('')}</div><div class="form-error" role="alert" hidden></div>${this.edit?'<div class="actions">'+submit('保存本库资源参数')+btn('撤销上次本库配置','config',{reset:'undo',global:true})+'</div>':'<small>当前为只读模式，仅展示实际配置。</small>'}</form></details>`;
    }
    const fieldsHTML=Object.entries(fields).map(([k,[d,min,max,name,desc]])=>`<label>${name}<input type="number" step="${Number.isInteger(d)?1:'any'}" name="${k}" min="${min}" max="${max}" value="${values[k]}" required><small>默认 ${d} · ${desc}</small></label>`).join('');
    return `<details class="panel" id="settings" hidden><summary>${titles[this.page][0]}参数</summary><form data-op="config" class="stack"><div class="formgrid">${fieldsHTML}</div><div class="form-error" role="alert" hidden></div>${this.page==='memory'?'<div id="curve" class="note"></div>':''}${this.edit?'<div class="actions">'+submit('保存参数')+btn('撤销上次配置','config',{reset:'undo',global:this.page==='resources'})+'</div>':'<small>请在独立审核台修改。</small>'}</form></details>`;
  }
  curve(){
    if(!this.$('#curve'))return;
    const rate=Number(this.$('[name=lambda]').value);
    this.$('#curve').innerHTML=`<svg viewBox="0 0 340 60" width="100%" height="78"><path stroke="#38bdf8" stroke-width="2" fill="none" d="${Array.from({length:91},(_,i)=>(i?'L':'M')+(i*3.7+3)+' '+(58-55*Math.exp(-rate*24*i*4))).join(' ')}"/></svg>基准半衰期 ${(Math.log(2)/rate/24).toFixed(1)} 天 · 试算 360 天后的强度 ${Math.exp(-rate*24*360).toFixed(3)}（起始为 1）`;
  }
}
function mount(host,embedded=true,opts={}){
  const desk=new Desk(host,embedded);
  if(opts.sessionId)desk.setHostSession(opts.sessionId);
  const off=opts.onSession?.(sid=>desk.setHostSession(sid));
  return ()=>{off?.();desk.dispose()};
}
function apply(ctx){
  const key='hui-memory';
  const listeners=new Set();
  let lastSessionId=null;
  const pickSessionId=v=>{
    if(typeof v==='string'&&v.trim())return v.trim();
    if(!v||typeof v!=='object')return null;
    for(const cand of [v.sessionId,v.conversationId,v.session?.id,v.agent?.session?.id,v.conversation?.id,v.id]){
      if(typeof cand==='string'&&cand.trim())return cand.trim();
    }
    return null;
  };
  const notifySession=raw=>{
    const sid=pickSessionId(raw);
    if(!sid||sid===lastSessionId)return;
    lastSessionId=sid;
    for(const fn of listeners)try{fn(sid)}catch{}
  };
  const onSession=fn=>{
    listeners.add(fn);
    if(lastSessionId)try{fn(lastSessionId)}catch{}
    return ()=>listeners.delete(fn);
  };
  const readUrlSession=()=>{
    try{
      const q=new URLSearchParams(location.search);
      const fromQ=q.get('sessionId')||q.get('conversationId')||q.get('session');
      if(fromQ)return notifySession(fromQ);
      const m=(location.pathname+' '+location.hash).match(/(?:conversation|session)s?[\/=:]([a-zA-Z0-9_-]{8,64})/i);
      if(m?.[1])notifySession(m[1]);
    }catch{}
  };
  readUrlSession();
  if(typeof window!=='undefined'&&window.addEventListener){
    window.addEventListener('popstate',readUrlSession);
    window.addEventListener('hashchange',readUrlSession);
  }
  if(typeof ctx?.on==='function'){
    for(const ev of ['conversation/select','conversation/active','conversation/change','session/select','session/active','session/change','agent/select','agent/status']){
      try{ctx.on(ev,payload=>notifySession(payload))}catch{}
    }
  }
  function Panel(props){
    const el=React.useRef(null);
    React.useEffect(()=>{
      const sid=pickSessionId(props);
      if(sid)notifySession(sid);
    },[props?.sessionId,props?.conversationId,props?.id]);
    React.useEffect(()=>mount(el.current,true,{sessionId:pickSessionId(props)||lastSessionId,onSession}),[]);
    return React.createElement('div',{ref:el,style:{height:'100%',minHeight:480,width:'100%'}});
  }
  ctx.slots.register({name:'main',key},props=>{
    if(React)return React.createElement(Panel,props);
    const host=div('hui-host');mount(host,true,{sessionId:pickSessionId(props)||lastSessionId,onSession});return host;
  });
  if(React){
    function SaveMessage({sessionId,messageId}){
      const [label,setLabel]=React.useState('写入资料');
      React.useEffect(()=>{
        setLabel('写入资料');
        if(sessionId)notifySession(sessionId);
      },[sessionId,messageId]);
      async function save(){
        setLabel('写入中');
        try{
          const res=await fetch('/hui-memory/doc-from-message',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId,messageId})});
          const value=await res.json();setLabel(res.ok?'已写入':value.error||'写入失败');
        }catch{setLabel('写入失败，重试')}
      }
      return React.createElement('button',{type:'button',onClick:save,disabled:['已写入','写入中'].includes(label),title:'只保存本会话的公开回答，排除工具和内部快照'},label);
    }
    ctx.slots.register({name:'conversation.chat.assistant-actions',id:key+'-doc-save',order:91,inject:id=>({sessionId:typeof id==='string'?id:''})},SaveMessage);
  }
  ctx.slots.register({name:'sidebar.panellist',id:key,order:12,label:()=>'潮汐'},()=>React?React.createElement('span',null,'◎'):div('','◎'));
}
module.exports={name:'hui-memory',inject:['slots'],apply,mount};
