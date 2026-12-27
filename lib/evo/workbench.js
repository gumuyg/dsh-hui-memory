const STATUS_TEXT={fixed:'保护',archived:'归档',pending:'待核',superseded:'已更正',active:'活跃',deep:'深层'},STATUS_COLOR={};
const kinds={experience:'经历',fact:'事实',preference:'偏好',knowledge:'知识',lesson:'经验',hypothesis:'推断',goal:'目标',card:'主题卡',core:'人格核心',document:'原文',passage:'片段',entity:'实体'};
const titles={
  memory:['记忆库','浏览记忆、核实来源，或提交更正。','M3 5h7l2 2h9v12H3z M6 11h12M6 15h8'],
  recall:['召回','查看排序原因、历史依据与注入反馈。','M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0'],
  reflection:['自主进化','对照任务结果，审核改进建议。','M4 10a8 8 0 1 1 2 8M4 4v6h6M12 7v5l3 2'],
  replay:['回放','先检查衰减与强化的影响，再结算。','M4 4v16 M20 5L7 12l13 7z'],
  brain:['大脑','从个人经历中提炼认知，单独审核人格变化。','M12 4v16M8 7a4 4 0 0 1 8 0M7 6a6 6 0 0 0-2 11 5 5 0 0 0 7 2 5 5 0 0 0 7-2A6 6 0 0 0 17 6'],
  docs:['资料','分别保存内部原文与外部资料，按版本追踪引用。','M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3zM12 6v14'],
  atlas:['星图','查看主题交叉、证据关系与路径。','M7 6l10 5-9 7zM3 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0 M17 11a2 2 0 1 1 4 0 2 2 0 1 1-4 0 M4 18a2 2 0 1 1 4 0 2 2 0 1 1-4 0'],
  archive:['归档','保留触底记录、修正历史和原文版本。','M3 4h18v5H3zM5 9v11h14V9M9 13h6'],
  links:['连接','按来源、方向和证据检查关联。','M9 15l6-6M8 8l2-2a5 5 0 0 1 7 7l-2 2M16 16l-2 2a5 5 0 0 1-7-7l2-2'],
  spaces:['记忆空间','管理当前库的空间与单向只读授权。','M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5'],
  resources:['设置','配置模型、系统资源与备份诊断。','M3 6h18M3 12h18M3 18h18M9 4v4M16 10v4M7 16v4']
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
const split=(left,right)=>`<div class="split"><div class="stack">${left}</div><div class="stack inspector">${right}</div></div>`;
const local=(k,def)=>{try{return JSON.parse(localStorage.getItem(k))||def}catch{return def}};
const persist=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch{}};
class Desk{
  constructor(host,embedded){
    this.embedded=embedded;this.el=host.shadowRoot||host.attachShadow({mode:'open'});
    this.$=sel=>this.el.querySelector(sel);
    this.library=embedded?null:new URLSearchParams(location.search).get('library');this.views=new Map();
    this.space='default';this.page='atlas';this.filter={};this.map={};this.rev=0;
    if(!embedded){
      const frag=location.hash.slice(1);
      if(/^[a-f0-9]{64}$/.test(frag)){
        sessionStorage.setItem('hui-review',frag);history.replaceState(null,'',location.pathname+location.search);
      }
      this.token=sessionStorage.getItem('hui-review')||'';
      const query=new URLSearchParams(location.search);
      this.page=Object.hasOwn(titles,query.get('page'))?query.get('page'):'atlas';
      this.space=query.get('space')||'default';
      this.embedded=query.get('embedded')==='1';
      try{const view=JSON.parse(query.get('view')||'{}');
        if(view&&typeof view==='object'&&!Array.isArray(view))this.map=view}catch{}
    }
    this.el.innerHTML=`<style>${css}</style><div class="shell"><aside class="rail"><div class="brand"><svg viewBox="0 0 40 40" fill="none" stroke="#c2ead3" stroke-width="2.2"><circle cx="20" cy="20" r="17"/><path d="M4 19q9-14 19 0t13-2M5 25q9-14 19 0t11-2"/><circle cx="24" cy="10" r="2" fill="#efc587" stroke="none"/></svg><div><b>洄</b><small>记忆工作台</small></div></div><nav>${['atlas','reflection','memory','links','replay','brain','docs','spaces','resources'].map(id=>[id,titles[id]]).map(([id,[label,,path]])=>`<button title="${label}" aria-label="${label}" data-act="page" data-json="&quot;${id}&quot;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg><span>${label}</span></button>`).join('')}</nav><footer><small>审核候选版<br><span id="version"></span></small></footer></aside><div class="surface"><div class="bar"></div><main></main></div></div><div role="status" class="toast"></div>`;
    this.$('.shell').onclick=e=>{
      const b=e.target.closest('[data-act]');if(!b)return;
      this.run(b,()=>this.action(b.dataset.act,JSON.parse(b.dataset.json||'{}')));
    };
    this.$('.shell').onsubmit=e=>{
      e.preventDefault();const f=e.target;
      this.run(e.submitter,()=>this.submit(f.dataset.op,Object.fromEntries(new FormData(f)),f));
    };
    this.$('.shell').onchange=e=>{
      if(e.target.id==='library'){
        this.views.set(this.library,{space:this.space,filter:this.filter,map:this.map});
        this.library=e.target.value;
        Object.assign(this,this.views.get(this.library)||{space:'default',map:{},filter:{}});
        this.rows=[];this.info=null;this.legacy=null;this.refresh();return;
      }
      if(e.target.id==='space'){this.space=e.target.value;this.filter={};this.map={};this.refresh()}
      if(e.target.name==='lambda')this.curve();
    };
    this.refresh();
  }
  async req(op,args={}){
    const rev=this.rev;
    const res=await fetch('/hui-memory/evo',{method:'POST',headers:{'Content-Type':'application/json','x-hui-review':this.token||'','x-hui-admin':this.admin||''},
      body:JSON.stringify({op,library:this.library,epoch:this.catalog?.epoch,args:{...args,space:this.embedded&&!this.admin?undefined:this.space},embedded:this.embedded}),signal:this.abort.signal});
    const data=await res.json();
    if(this.rev!==rev)throw new DOMException('已切换','AbortError');
    if(res.status===403&&this.admin){this.admin=null;this.catalog=null}
    if(!res.ok)throw Error(data.error||'请求失败');
    return data;
  }
  notice(text,err=false){
    const el=this.$('.toast');el.classList.toggle('error',err);el.textContent=text;
    clearTimeout(this.timer);this.timer=setTimeout(()=>el.textContent='',err?9000:3800);
  }
  async run(b,fn){
    if(b)b.disabled=true;
    try{await fn()}catch(e){if(e.name!=='AbortError')this.notice(e.message,true)}
    finally{if(b)b.disabled=false}
  }
  dispose(){
    this.release?.();this.release=null;this.abort?.abort();this.rev++;clearTimeout(this.timer);this.$('.toast').textContent='';
  }
  async refresh(){
    this.dispose();this.abort=new AbortController();
    const rev=this.rev,page=this.page,main=this.$('main'),[title,subtitle]=titles[page];
    this.el.querySelectorAll('nav button').forEach(b=>b.classList.toggle('sel',JSON.parse(b.dataset.json)===(["archive","recall"].includes(page)?"memory":page)));
    main.innerHTML=empty('正在读取空间…');
    try{
      if(!this.catalog){
        this.catalog=await this.req('libraries');
        if(!this.library)this.library=this.catalog.entries[0].id;
      }
      const info=await this.req('summary');
      if(rev!==this.rev)return;
      this.info=info;this.space=info.id;this.edit=info.operator;
      this.$('#version').textContent=info.version||'';
      if(!this.embedded){
        const query=new URLSearchParams({page,library:this.library,space:this.space});
        if(page==='atlas')query.set('view',JSON.stringify(this.map));
        history.replaceState(null,'',location.pathname+'?'+query);
      }
      this.$('.bar').innerHTML=`<div class="actions"><button type="button" class="fold" aria-label="折叠导航" data-act="fold">☰</button><select id="library" aria-label="记忆库">${this.catalog.entries.map(s=>opt(s.id,s.name,this.library)).join('')}</select>${this.catalog.create?btn('在此库新建会话','newChat'):''}<span class="tagline">空间</span><select id="space" aria-label="记忆空间">${info.spaces.map(s=>opt(s.id,s.name,info.id)).join('')}</select></div><div class="actions"><span class="status">${this.admin?'临时管理':this.edit?'独立审核台':'宿主浏览'} · ${info.paused?'反思已暂停':'运行中'}</span>${this.catalog.create?btn(this.admin?'退出管理':'临时管理','admin',{},'slim'):''}${btn('刷新','refresh',{},'slim')}</div>`;
      main.classList?.toggle('is-atlas',page==='atlas');
      const content=await this.render(page);
      if(rev!==this.rev)return;
      main.innerHTML=`<header><div><h1>${title}</h1><small>${subtitle}</small></div><div class="actions">${['memory','archive','recall'].includes(page)?btn('记忆列表','page','memory')+btn('召回与评价','page','recall')+btn('归档','page','archive'):''}${this.info.groups[page]?btn('参数与试算','settings'):''}${this.edit&&['memory','docs','brain'].includes(page)?btn(({memory:'＋ 记录记忆',docs:'＋ 导入资料',brain:'＋ 设定目标'})[page],'add',{},'primary'):''}</div></header><div class="stack">${this.options()}${content}</div>`;
      this.curve();
      if(page==='atlas')await this.showMap();
      else if(this.$('#detail')&&this.rows?.length)await this.inspect(this.rows[0].id,false);
      if(this.$('#detail')&&!this.rows?.length)this.$('#detail').innerHTML=card('记录详情',empty('从列表中选择一条记录'));
    }catch(e){
      if(rev===this.rev)main.innerHTML=empty('读取失败',e.message)+btn('重试','refresh');
    }
  }
  options(){
    const fields=this.info.groups[this.page];if(!fields)return '';
    const values=this.info.cfg[this.page];
    const fieldsHTML=Object.entries(fields).map(([k,[d,min,max,name,desc]])=>`<label>${name}<input type="number" step="${Number.isInteger(d)?1:'any'}" name="${k}" min="${min}" max="${max}" value="${values[k]}" required><small>默认 ${d} · ${desc}</small></label>`).join('');
    return `<details class="panel" id="settings" hidden><summary>${titles[this.page][0]}参数</summary><form data-op="config" class="stack"><div class="formgrid">${fieldsHTML}</div>${this.page==='memory'?'<div id="curve" class="note"></div>':''}${this.edit?'<div class="actions">'+submit('保存参数')+btn('撤销上次配置','config',{reset:'undo',global:this.page==='resources'})+'</div>':'<small>请在独立审核台修改。</small>'}</form></details>`;
  }
  curve(){
    if(!this.$('#curve'))return;
    const rate=Number(this.$('[name=lambda]').value);
    this.$('#curve').innerHTML=`<svg viewBox="0 0 340 60" width="100%" height="78"><path stroke="#1a7763" stroke-width="2" fill="none" d="${Array.from({length:91},(_,i)=>(i?'L':'M')+(i*3.7+3)+' '+(58-55*Math.exp(-rate*24*i*4))).join(' ')}"/></svg>基准半衰期 ${(Math.log(2)/rate/24).toFixed(1)} 天 · 试算 360 天后的强度 ${Math.exp(-rate*24*360).toFixed(3)}（起始为 1）`;
  }
}
function mount(host,embedded=true){
  const desk=new Desk(host,embedded);return ()=>desk.dispose();
}
function apply(ctx){
  const key='hui-memory';
  function Panel(){
    const el=React.useRef(null);
    React.useEffect(()=>mount(el.current),[]);
    return React.createElement('div',{ref:el,style:{height:'100%',minHeight:480,width:'100%'}});
  }
  ctx.slots.register({name:'main',key},()=>{
    if(React)return React.createElement(Panel);
    const host=div('hui-host');mount(host);return host;
  });
  if(React){
    function SaveMessage({sessionId,messageId}){
      const [label,setLabel]=React.useState('写入资料');
      React.useEffect(()=>setLabel('写入资料'),[sessionId,messageId]);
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
  ctx.slots.register({name:'sidebar.panellist',id:key,order:12,label:()=>'洄 · 记忆'},()=>React?React.createElement('span',null,'◎'):div('','◎'));
}
module.exports={name:'hui-memory',inject:['slots'],apply,mount};
