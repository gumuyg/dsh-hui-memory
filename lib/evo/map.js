Desk.prototype.mapMarkup=async function(){
  const cfg=this.info.cfg.atlas;
  const m=this.map,limit=this.embedded?Math.min(3000,m.limit||cfg.embedded):m.limit||cfg.full;
  this.g=await this.req('graph',{...m,limit});
  const g=this.g;
  for(const n of g.nodes)n.claim=prose(n.claim);
  const regions=`<div class="mapbar">${btn('全部分区','region',{region:''})}${g.regions.map(r=>btn(prose(r.label)+' '+r.size+' · 交叉 '+r.cross,'region',{region:r.key},m.region===r.key?'primary':'')).join('')}</div>`;
  const head=`<form class="filter" data-op="map"><input name="q" placeholder="查找标题、正文或编号" aria-label="星图搜索" value="${h(m.q)}">
    <select name="limit" aria-label="节点上限">${(this.embedded?[1000,2000,3000]:[1000,2000,3000,5000,10000,20000]).map(n=>opt(n,n+' 节点',limit)).join('')}</select>${submit('定位')}${btn('复位','resetMap')}${btn('独立视图','jump')}</form>`;
  const path=`<form class="filter" data-op="path">
    <input name="from" required placeholder="起点编号" value="${h(m.from)}"><input name="to" required placeholder="终点编号" value="${h(m.to)}">
    <select name="mode">${[['short','最短路径'],['strong','最强关联'],['causal','有证据的因果']].map(([k,v])=>opt(k,v,m.mode)).join('')}</select>${submit('计算路径')}${btn('清除路径','clearPath')}</form>`;
  const pathInfo=g.path?`<div class="stack">${g.path.edges.map((e,i)=>`<div>${detailButton(g.path.ids[i])} ${g.path.ids[i]===e.src?'→':'←'} ${h(edgeName(e.kind))} · ${e.weight.toFixed(3)} ${detailButton(g.path.ids[i+1])}</div>`).join('')}${g.path.weight!=null?'关联乘积 '+g.path.weight.toPrecision(4):''}</div>`:m.from&&m.to?'<p class="note">两点间没有符合条件的路径。</p>':'';
  const summary=`<div class="row"><small>已绘制 ${g.nodes.length} / 全库 ${g.total} · ${g.edges.length} 条关系　拖动旋转，滚轮缩放</small><div class="actions">${m.region?btn(m.cross?'全部成员':'只看交叉','cross'):''}${m.offset?btn('上一组','group',{offset:m.offset-g.cap}):''}${(m.offset||0)+g.cap<g.matched?btn('下一组','group',{offset:(m.offset||0)+g.cap}):''}</div></div>`;
  return `<div class="universe"><div class="lenses stack"><h2>查找星点</h2>${head}
    <h2>主题分区</h2>${regions}${block('路径查询',path+pathInfo,!!m.from)}${jsonBlock('跨区关联汇总',g.bridges)}</div>
    <div class="orbit"><div id="sky" class="map"><span class="mapinfo">正在计算布局…</span></div>
    <div id="detail" hidden></div><div class="mapfoot">${summary}</div></div></div>`;
};
Desk.prototype.showMap=async function(){
  const g=this.g,m=this.map,el=this.$('#sky'),info=this.$('.mapinfo');
  // 空库也订阅变化。只比较当前空间版本，不在拖动或填写表单时清空视图。
  const {signal}=this.abort,main=this.$('main');
  let editing=false;
  main.addEventListener('input',()=>editing=true,{signal});
  main.addEventListener('change',()=>editing=true,{signal});
  let poll;
  const schedule=()=>{poll=setTimeout(check,3000)};
  const check=async()=>{
    if(signal.aborted||!el.isConnected)return;
    if(!document.hidden&&el.getClientRects().length){
      try{
        const state=await this.req('graph-state');
        if(signal.aborted)return;
        if(state.rev!==g.rev||state.now>=g.expires){
          if(editing){
            info.textContent='星图有更新，完成输入后请刷新';return;
          }
          if(!this.scene?.dragging&&!this.scene?.dragNode&&!main.querySelector('input:focus,textarea:focus,select:focus')){
            return this.refresh();
          }
        }
      }catch{if(signal.aborted)return}
    }
    schedule();
  };
  signal.addEventListener('abort',()=>clearTimeout(poll),{once:true});schedule();
  if(!g.nodes.length){info.textContent='没有符合筛选条件的星点';return}
  const key='hui.map.2:'+this.catalog.epoch+':'+this.library+':'+this.space,stored=local(key,{});
  let worker,scene,timer;
  const save=()=>{
    if(!scene||g.path)return;
    persist(key,{view:scene.getView(),positions:[...scene.manualPos].slice(-500),focus:m.focus||''});
  };
  const changed=()=>{clearTimeout(timer);timer=setTimeout(save,200)};
  let watch,low=0;
  const reduce=reason=>{
    if(signal.aborted||g.path)return;
    clearInterval(watch);
    const limit=[10000,5000,3000,2000,1000].find(n=>n<g.nodes.length);
    if(!limit&&!editing){this.map={...m,flat:true};return this.refresh()}
    if(editing){
      info.textContent=reason+' · 请缩小范围或切换列表';return;
    }
    this.map={...m,limit,offset:0,down:reason};
    this.refresh();
  };
  this.release=()=>{clearInterval(watch);clearTimeout(timer);save();scene?.dispose();worker?.terminate();this.scene=null};
  if(!g.path){
    const regions=g.regions.filter(r=>r.ids.length);
    try{
      const url=URL.createObjectURL(new Blob([layoutCode],{type:'text/javascript'}));
      worker=new Worker(url);URL.revokeObjectURL(url);
      g.positions=await new Promise((resolve,reject)=>{
        worker.onmessage=e=>resolve(e.data);worker.onerror=reject;
        this.abort.signal.addEventListener('abort',()=>reject(new DOMException('cancel','AbortError')),{once:true});
        worker.postMessage({nodes:g.nodes.map(n=>({id:n.id})),edges:g.edges.map(({src,dst,w})=>({src,dst,w})),regions});
      });
    }catch(e){if(e.name==='AbortError')throw e}
    finally{worker?.terminate()}
  }
  const pick=async node=>{
    if(node.virtual)return this.action('region',{region:node.regionKey||''});
    m.focus=node.id;m.detail=true;scene.setFocus(node.id);save();await this.inspect(node.id);
  };
  try{
    if(m.flat)throw Error('低负载模式');
    scene=this.scene=new Scene3D(el,{onPick:node=>this.run(null,()=>pick(node)),onNodeMoved:changed});
    scene.manualPos=new Map(stored.positions||[]);
    scene.setData(g);if(!g.path)scene.setView(m.view||stored.view);
    delete m.view;
    el.addEventListener('pointerup',changed);el.addEventListener('wheel',changed,{passive:true});
    info.textContent=g.nodes.length+' 颗星'+(g.refresh?.mode==='delta'?' · 增量更新':'')+(!g.path&&g.edges.length>1800?' · 连线抽样':'')+' · '+(g.positions?'后台布局':'本地布局');
    el.dataset.ready='webgl';
    el.dataset.count=String(g.nodes.length);
    if(m.down)info.textContent+=' · 自动降档';
    const canvas=scene.canvas;
    canvas.addEventListener('webglcontextlost',()=>reduce('图形上下文丢失'),{signal});
    let frames=canvas.huiFrames||0,last=performance.now();
    watch=setInterval(()=>{
      const end=performance.now(),next=canvas.huiFrames||0,dt=end-last;
      const slow=(next-frames)*1000/dt<(scene.reducedMotion?6:18);
      const mem=performance.memory;
      const pressure=mem&&mem.usedJSHeapSize>mem.jsHeapSizeLimit*.8;
      const visible=!document.hidden&&el.getClientRects().length&&dt<10000;
      low=visible&&(slow||pressure)?low+1:0;
      last=end;frames=next;
      if(low>=3&&!scene.dragNode&&!scene.dragging)reduce('绘制负载过高');
    },5000);
  }catch(e){
    scene?.dispose();this.scene=scene=null;
    if(!m.flat&&g.nodes.length>1000&&!editing&&!g.path)return reduce('图形初始化失败');
    info.textContent='二维视图 · 点击星点查看详情';el.dataset.ready='2d';
    const canvas=document.createElement('canvas');canvas.width=1400;canvas.height=900;el.append(canvas);
    const ctx=canvas.getContext('2d'),pos=new Map();
    g.nodes.slice(0,1000).forEach((v,i)=>{
      const angle=i*2.4,r=Math.sqrt((i+1)/Math.min(1000,g.nodes.length));
      pos.set(v.id,[700+620*r*Math.cos(angle),450+400*r*Math.sin(angle)]);
    });
    ctx.strokeStyle='#8dbddd39';
    for(const e of g.edges)if(pos.has(e.src)&&pos.has(e.dst)){
      ctx.beginPath();ctx.moveTo(...pos.get(e.src));ctx.lineTo(...pos.get(e.dst));ctx.stroke();
    }
    for(const pt of pos.values()){ctx.beginPath();ctx.arc(...pt,5,0,7);ctx.fillStyle='#a1e8da';ctx.fill()}
    canvas.onclick=e=>{
      const x=e.offsetX*1400/canvas.clientWidth,y=e.offsetY*900/canvas.clientHeight;
      for(const [id,p] of pos)if(Math.hypot(p[0]-x,p[1]-y)<15){m.focus=id;m.detail=true;this.run(null,()=>this.inspect(id));break}
    };
  }
  const focus=g.nodes.find(x=>x.id===(m.focus||stored.focus))||g.nodes[0];
  m.focus=focus.id;this.rows=[focus];
  await this.inspect(focus.id,false);

};
Desk.prototype.change=async function(op,data){
  if(['approve','undo','replay','revert','rebuild','permit','revoke','controls','undoCard','provider','offer','withdraw','borrow','reindex','stop-skill'].includes(op)&&!confirm('请核对当前空间和所选操作，确认后写入审核库。'))return;
  this.notice('正在处理…');
  const result=await this.req(op,data);
  let msg='已保存';
  if(op==='provider-test')msg='本机模型可用 · '+result.model+' · '+result.digest.slice(0,10);
  if(op==='proposal'){msg='方案已提交，请在反思中审核';this.page='reflection'}
  if(op==='model-test')msg='已通过连接验证';
  if(op==='remember')msg=result.duplicate?'存在相同记录，已复用':'记忆已保存';
  if(op==='reflect')msg=result.stopped?'本次未执行，请查看暂停或限频状态':'已分析 '+result.processed+' 条事件，生成 '+result.pending.length+' 个方案';
  if(op==='connection')msg='连接成功 · '+result.dimensions+' 维 · '+Math.round(result.ms)+' ms';
  if(op==='docs')msg='已导入 '+result.filter(x=>x.ok&&!x.duplicate).length+' 份 · 重复 '+result.filter(x=>x.duplicate).length+' 份 '+result.filter(x=>!x.ok).map(x=>'第 '+(x.index+1)+' 份失败 '+x.error).join(' ');
  if(op==='deep')msg='提炼 '+result.cards.length+' 张卡，需复核 '+result.issues.length+' 条';
  if(op==='create'){this.space=result.id;this.map={};this.filter={}}
  if(op==='feedback'&&!result.saved)msg='本任务已反馈，不重复计入';
  await this.refresh();this.notice(msg);
};
Desk.prototype.action=async function(act,a){
  switch(act){
    case 'admin':{
      if(this.admin){this.admin=null;this.space='default';this.filter={};this.map={};this.views.clear();this.catalog=null;return this.refresh()}
      const code=prompt('输入本机签发的 15 分钟管理码。请勿发给模型或其他人。');
      if(!code)return;
      this.admin=code.trim();return this.refresh();
    }
    case 'fold':this.$('.shell').classList.toggle('compact');return;
    case 'closeDetail':this.map.detail=false;this.$('#detail').hidden=true;return;
    case 'newChat':await this.req('start-session');return this.notice('已绑定当前库，请从 DSH 会话列表打开');
    case 'page':this.page=a;this.filter={};break;
    case 'inspect':return this.inspect(a.id);
    case 'add':case 'settings':{
      const panel=this.$('#'+act);panel.hidden=!panel.hidden;panel.open=!panel.hidden;return;
    }
    case 'extractAll':{
      if(!confirm('将分段发送该资料原文到当前 DSH 已选模型。继续提交吗？'))return;
      await this.req('extract',a);this.notice('已排队，空闲后处理。可在设置页查看进度。');return;
    }
    case 'refresh':break;
    case 'legacy':this.legacy=a;break;
    case 'offset':Object.assign(this.filter,a);break;
    case 'region':this.map={...a,q:this.map.q,focus:this.map.focus,limit:this.map.limit};break;
    case 'cross':Object.assign(this.map,{cross:!this.map.cross,offset:0});break;
    case 'group':Object.assign(this.map,a);break;
    case 'mapFrom':case 'mapTo':{
      const field=this.$(act==='mapFrom'?'[name=from]':'[name=to]');
      field.value=a.id;field.dispatchEvent(new Event('input',{bubbles:true}));return;
    }
    case 'clearPath':delete this.map.from;delete this.map.to;break;
    case 'resetMap':this.map={};this.scene?.resetView();this.scene?.manualPos.clear();break;
    case 'jump':{
      const q=new URLSearchParams({page:'atlas',library:this.library,space:this.space,view:JSON.stringify({...this.map,view:this.scene?.getView()})});
      window.open('/hui-memory/panel?'+q+(this.token?'#'+this.token:''),'_blank','noopener,noreferrer');return;
    }
    case 'rate':{
      const query=prompt('提供用于排名对照的原问题。留空只结算反馈，不生成调权方案。');
      if(query!==null)await this.change('feedback',{...a,query});return;
    }
    case 'export':{
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([JSON.stringify(this.info.cfg,null,2)],{type:'application/json'}));
      link.download='hui-config.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);return;
    }
    default:return this.change(act,a);
  }
  await this.refresh();
};
Desk.prototype.submit=async function(op,a,f){
  switch(op){
    case 'outcome':return this.change(op,{...a,success:a.success==='yes',vote:Number(a.vote)});
    case 'growth-options':return this.change(op,{patch:Object.fromEntries(Object.entries(a).map(([k,v])=>[k,Number(v)]))});
    case 'offer':return this.change(op,{...a,expires:Math.floor(Date.now()/1000)+3600*Number(a.hours)});
    case 'assign':return this.change('model-edit',{entry:{action:'assign',...a}});
    case 'model':{
      const {generate,reflect,extract,...x}=a;
      return this.change('model-edit',{entry:{...x,context:+x.context,version:+x.version||undefined,enabled:x.enabled==='yes',port:+x.port,roles:['generate','reflect','extract'].filter(k=>a[k])}});
    }
    case 'map':this.map={region:this.map.region,cross:this.map.cross,focus:this.map.focus,...a,limit:Number(a.limit)};return this.refresh();
    case 'path':this.map={...this.map,...a,offset:0};return this.refresh();
    case 'filter':this.filter=a;return this.refresh();
    case 'config':return this.change('config',{global:this.page==='resources',patch:{[this.page]:Object.fromEntries(Object.entries(a).map(([k,v])=>[k,Number(v)]))}});
    case 'import':{
      const turn=this.rev;const {resources,...patch}=JSON.parse(await a.file.text());if(turn!==this.rev)return;return this.change('config',{patch});
    }
    case 'provider':return this.change('provider',{...a,port:Number(a.port),action:'save'});
    case 'proposal':return this.change(op,{...a,version:Number(a.version)});
    case 'auto':case 'permit':return this.change(op==='auto'?'controls':op,{...a,ids:a.ids.split(/[,，\s]+/).filter(Boolean),expires:Math.floor(Date.now()/1000)+3600*Number(a.hours)});
    case 'remember':return this.change(op,{input:a});
    case 'docs':return this.change(op,{files:[{...a,version:Number(a.version)}]});
    case 'files':{
      const turn=this.rev;
      const files=[];
      for(const file of f.elements.files.files){
        if(file.size>4000000)throw Error('单个文件过大，请拆分后导入');
        this.notice('正在读取 '+(files.length+1)+' / '+f.elements.files.files.length);
        files.push({source:file.name,title:file.name,body:await file.text()});
      }
      if(turn===this.rev)return this.change('docs',{files});return;
    }
    case 'search':{
      const {hits,stats}=await this.req('search',a);
      this.$('#hits').innerHTML=tag(stats.ms.toFixed(1)+' ms',stats.degraded?'已降级':hits.length+' 条')+(hits.map(v=>`<div class="item"><b>${h(prose(v.item.claim))}</b><p>${h(prose(v.item.body.slice(0,500)))}</p><small>${h(v.reasons.join(' / '))} · ${v.score.toFixed(3)}</small>${v.item.shared?badge('只读来源 '+v.item.space):detailButton(v.item.id,'查看依据')}</div>`).join('')||empty('没有相关记录'));
      return;
    }
    default:return this.change(op,a);
  }
};
