const ATLAS_LAYERS=[
  {key:'memory',label:'记忆单元',kinds:['fact','preference','lesson','experience','hypothesis'],def:true},
  {key:'cards',label:'主题卡',kinds:['card'],def:true},
  {key:'persona',label:'人格与目标',kinds:['core','goal'],def:true},
  {key:'knowledge',label:'提炼知识',kinds:['knowledge'],def:false},
  {key:'passage',label:'原文片段',kinds:['passage'],def:false},
  {key:'document',label:'原始文档',kinds:['document'],def:false},
  {key:'entity',label:'主题实体',kinds:['entity'],def:false},
];
Desk.prototype.mapMarkup=async function(){
  const cfg=this.info.cfg.atlas;
  const m=this.map,limit=this.embedded?Math.min(3000,m.limit||cfg.embedded):m.limit||cfg.full;
  const raw=await this.req('graph',{...m,limit});
  const layerKey='hui.layers.'+JSON.stringify([this.library,this.space]);
  if(this.layerKey!==layerKey){
    this.layerKey=layerKey;
    this.atlasLayers=local(layerKey,{});
    this.legendOpen=false;
  }
  const layerState=this.atlasLayers;
  const layerOn=l=>layerState[l.key]===undefined?!!l.def:!!layerState[l.key];
  const layerSummary=ATLAS_LAYERS.map(l=>({...l,on:layerOn(l),count:raw.nodes.filter(n=>l.kinds.includes(n.kind)).length}));
  let g=raw,hiddenCount=0;
  if(!m.q&&!m.from&&!m.to&&!raw.path){
    const allowed=new Set(ATLAS_LAYERS.filter(l=>layerOn(l)).flatMap(l=>l.kinds));
    const nodes=raw.nodes.filter(n=>allowed.has(n.kind)||n.id===m.focus);
    hiddenCount=raw.nodes.length-nodes.length;
    const ids=new Set(nodes.map(n=>n.id)),byId=new Map(nodes.map(n=>[n.id,n]));
    const edges=raw.edges.filter(e=>ids.has(e.src)&&ids.has(e.dst));
    const regions=raw.regions.map(r=>{
      const rids=r.ids.filter(id=>ids.has(id)),topics={};
      for(const id of rids){const n=byId.get(id);if(n?.topic)topics[n.topic]=(topics[n.topic]||0)+1}
      return {...r,ids:rids,size:rids.length,topics};
    }).filter(r=>r.ids.length);
    g={...raw,nodes,edges,regions,hiddenCount};
  }else g={...raw,hiddenCount:0};
  this.g=g;
  const regions=`<div class="mapbar">${btn('全部主题','region',{region:''})}${g.regions.map(r=>{
    const active=m.region===r.key;
    return `<div class="theme"><i style="--dot:${h(r.color)}"></i>${btn(prose(r.label)+'  '+r.size,'region',{region:r.key},active?'primary':'')}</div>`+
      (active?Object.entries(r.topics).sort((a,b)=>b[1]-a[1]).slice(0,24).map(([topic,n])=>btn('↳ '+topic+'  '+n,'topic',{topic},m.topic===topic?'primary':'slim')).join(''):'');
  }).join('')}</div>`;
  const title=id=>g.nodes.find(x=>x.id===id)?.claim||'记录';
  const head=`<form class="filter" data-op="map"><input name="q" placeholder="搜索全部记忆和正文" aria-label="星图搜索" value="${h(m.q)}">
    <select name="limit" aria-label="节点上限">${(this.embedded?[1000,2000,3000]:[1000,2000,3000,5000,10000,20000]).map(n=>opt(n,n+' 节点',limit)).join('')}</select>${submit('定位')}${btn('复位','resetMap')}${btn('独立视图','jump')}</form>`;
  const path=`<form class="filter" data-op="path">
    ${picker('from','起点名称',m.from,title(m.from))}${picker('to','终点名称',m.to,title(m.to))}
    <select name="mode">${[['short','最短路径'],['strong','最强关联'],['causal','有证据的因果']].map(([k,v])=>opt(k,v,m.mode)).join('')}</select>${submit('计算路径')}${btn('清除路径','clearPath')}</form>`;
  const pathInfo=g.path?`<div class="stack">${g.path.edges.map((e,i)=>`<div>${detailButton(g.path.ids[i],title(g.path.ids[i]))} ${g.path.ids[i]===e.src?'→':'←'} ${h(edgeName(e.kind))} · ${e.weight.toFixed(3)} · ${date(e.at)} · ${e.evidence.length} 份依据 ${detailButton(g.path.ids[i+1],title(g.path.ids[i+1]))}</div>`).join('')}${g.path.weight!=null?'关联乘积 '+g.path.weight.toPrecision(4):''}</div>`:m.from&&m.to?'<p class="note">两点间没有符合条件的路径。</p>':'';
  const summary=`<div class="row"><small>已绘制 ${g.nodes.length} / 全库 ${g.total} · ${g.edges.length} 条关系${hiddenCount?` · 已聚合隐藏 ${hiddenCount} 个证据/实体星点`:''}　拖动旋转，滚轮缩放</small><div class="actions">${m.region?btn(m.cross?'全部成员':'只看交叉','cross'):''}${m.offset?btn('上一组','group',{offset:m.offset-g.cap}):''}${(m.offset||0)+g.cap<g.matched?btn('下一组','group',{offset:(m.offset||0)+g.cap}):''}</div></div>`;
  const textList=g.nodes.length?block(`当前星点文字入口 · ${g.nodes.length} 项（可直接点选追溯原文）`,`<div class="atlas-list">${g.nodes.slice(0,24).map(n=>btn((kinds[n.kind]?`[${kinds[n.kind]}] `:'')+prose(n.claim,48),'atlasPick',{id:n.id},m.focus===n.id?'primary slim':'slim')).join('')}${g.nodes.length>24?'<small>仅列出前 24 项，可缩小搜索词精确定位。</small>':''}</div>`,!!m.q):'';
  const aMode=this.atlasMode||'galaxy';
  this.lensesOpen=this.lensesOpen??!!(m.q||m.from||m.region);
  const regionLegend=g.regions.map(r=>`<span class="theme"><i style="--dot:${h(r.color)}"></i><span>${h(prose(r.label,28))} ${r.size}</span></span>`).join('');
  const layerBtns=layerSummary.map(l=>`<button type="button" class="${l.on?'primary':''}" data-act="atlasLayer" data-json="${h(JSON.stringify({key:l.key}))}" aria-pressed="${l.on}">${l.on?'✓':'○'} ${h(l.label)} <small>${l.count}</small></button>`).join('');
  const legend=`<div class="atlas-legend stack" data-testid="atlas-legend"><div class="row"><b>图例与图层</b><small>颜色 = 主题星座 · 悬停显示完整原句 · 默认聚合证据</small></div><div class="atlas-legend-regions">${regionLegend||'<small>当前没有主题星座</small>'}</div><div class="row atlas-layers" data-testid="atlas-layers">${layerBtns}</div><small>${hiddenCount?`已按默认图层聚合隐藏 ${hiddenCount} 个证据/实体星点；点上方图层可展开。`:'当前显示全部图层。'}</small></div>`;
  const modeBar=`<div class="atlas-modebar">
    <button type="button" class="${aMode==='galaxy'?'active':''}" data-act="atlasMode" data-json="&quot;galaxy&quot;">✦ 3D 旋转星海</button>
    <button type="button" class="${aMode==='orrery'?'active':''}" data-act="atlasMode" data-json="&quot;orrery&quot;">◎ 恒星旋绕系（行星+卫星）</button>
    <button type="button" id="btn-atlas-spin" class="${this.atlasSpin?'active':''}" data-act="atlasSpin">${this.atlasSpin?'⏸ 暂停自转':'▶ 开启自转'}</button>
    <button type="button" data-act="lenses" aria-expanded="${!!this.lensesOpen}" aria-controls="map-tools">查找关联</button>
  </div>`;
  return `<div class="universe"><div id="map-tools" class="lenses stack" ${this.lensesOpen?'':'hidden'}><div class="row"><h2>查找星点</h2>${btn('收起','lenses',{},'slim')}</div>${head}${textList}
    <h2>主题分区</h2>${regions}${block('路径查询',path+pathInfo+(g.path?.alternative?'<p>另一条路线 · '+h(g.path.alternative.join(' → '))+'</p>':''),!!m.from)}${block('读图说明','<p>颜色代表主主题，区心是汇总。支持「3D 旋转星海」与「恒星旋绕系（主恒星+行星+卫星）」双模式。距离和一般关联只表示布局或共现，不代表因果；请点开星点沿「提炼」「包含」核对原文。</p>')}${jsonBlock('跨区关联汇总',g.bridges)}</div>
    <div class="orbit"><div id="sky" class="map">${modeBar}<span class="mapinfo">正在计算布局…</span></div>
    <div id="detail" hidden></div><section id="pulse-hud" class="pulse-hud" hidden></section><details class="mapfoot" ${this.legendOpen?'open':''}><summary>图层 · ${g.nodes.length} 颗星</summary>${legend}${summary}${this.info.groups?.atlas?btn('星海显示参数','settings',{},'slim'):''}</details></div></div>`;
};
const computeOrreryLayout=(nodes,regions)=>{
  const all=nodes.concat({id:'hub:main'},regions.map(r=>({id:r.hubId})));
  const pos=new Float32Array(all.length*3);
  const idx=new Map(all.map((u,i)=>[u.id,i]));
  const orbits=[];
  const rotPt=(R,ang,tx,tz)=>{
    let x=Math.cos(ang)*R,y=0,z=Math.sin(ang)*R;
    const cx=Math.cos(tx),sx=Math.sin(tx);
    let y1=y*cx-z*sx,z1=y*sx+z*cx;
    const cz=Math.cos(tz),sz=Math.sin(tz);
    return [x*cz-y1*sz,x*sz+y1*cz,z1];
  };
  const mainIdx=idx.get('hub:main');
  if(mainIdx!=null)pos.set([0,0,0],mainIdx*3);
  const tiltTable=[[0.48,0.22],[-0.78,0.58],[0.88,-0.52],[-0.64,-0.82],[0.72,0.74],[-0.92,-0.34]];
  regions.forEach((r,ri)=>{
    const orbitR=88+ri*42;
    const [baseTx,baseTz]=tiltTable[ri%tiltTable.length];
    const tiltX=baseTx+Math.floor(ri/tiltTable.length)*0.12;
    const tiltZ=baseTz-Math.floor(ri/tiltTable.length)*0.1;
    const pAng=0.78+ri*1.68;
    const [px,py,pz]=rotPt(orbitR,pAng,tiltX,tiltZ);
    orbits.push({orbitR,tiltX,tiltZ,color:r.color||'#7dd3fc'});
    const hi=idx.get(r.hubId);
    if(hi!=null)pos.set([px,py,pz],hi*3);
    const total=Math.max(1,r.ids.length);
    r.ids.forEach((nid,mi)=>{
      const ni=idx.get(nid);if(ni==null)return;
      const mR=14+38*Math.cbrt((mi+1)/total);
      const uY=1-2*(((mi+0.5)/total)*0.84+0.08);
      const ringR=Math.sqrt(Math.max(0.1,1-uY*uY));
      const mAng=mi*2.399963+ri*1.1;
      pos.set([px+Math.cos(mAng)*ringR*mR,py+uY*mR*0.92,pz+Math.sin(mAng)*ringR*mR],ni*3);
    });
  });
  return {positions:pos,orbits};
};
Desk.prototype.renderPulseHud=function(){
  const hud=this.$('#pulse-hud');if(!hud)return;
  const pt=this.pulseTrace;
  if(!pt||this.page!=='atlas'||pt.library!==this.library||pt.space!==this.space){
    hud.hidden=true;hud.innerHTML='';return;
  }
  const {q,hits=[],stats={ms:0,degraded:false},receipts=[]}=pt;
  const hasSem=v=>Array.isArray(v.reasons)&&v.reasons.includes('语义');
  const anySem=hits.some(hasSem);
  const coreHeld=!!this.info?.coreHeld;
  const receiptByObj=new Map();
  for(const r of receipts){
    for(const s of r.result?.shown||[])if(!receiptByObj.has(s.id))receiptByObj.set(s.id,{task:r.task,at:r.at,version:s.version});
  }
  const receiptFor=v=>{
    const r=receiptByObj.get(v.item.id);
    return !v.item.shared&&r&&r.version===v.item.version?r:null;
  };
  const matchedReceipts=hits.filter(receiptFor).length;
  const semStage=stats.degraded?{cls:'warn',t:'降级词面'}:anySem?{cls:'ok',t:`${Math.round(stats.ms||0)}ms 语义`}:{cls:'ok',t:`${Math.round(stats.ms||0)}ms 词面`};
  const shieldStage=coreHeld?{cls:'warn',t:'核心超预算'}:{cls:'gold',t:'仅试查'};
  const hitRows=hits.slice(0,5).map((v,i)=>{
    const rec=receiptFor(v);
    const fbBtns=this.edit&&rec?btn('有用','rate',{signal:1,object:v.item.id,task:rec.task},'slim')+btn('误召','rate',{signal:-1,object:v.item.id,task:rec.task},'slim'):'';
    return `<div class="item" style="padding:8px 0"><div class="row"><b>#${i+1} ${h(prose(v.item.claim,46))}</b>${hasSem(v)?'<span class="badge">语义</span>':''}</div>
      <small>理由：${h((v.reasons||[]).join(' / '))}${v.cos>0?' · cos '+v.cos.toFixed(2):''}${rec?' · 近期交付过此版本':''}</small>
      <div class="actions">${btn('定位星点','atlasPick',{id:v.item.id},'slim')}${fbBtns}</div></div>`;
  }).join('');
  hud.innerHTML=`<div class="row"><div><b>✦ 3D 星海脉冲追踪</b> <span class="badge ${stats.degraded?'warn':''}">${stats.degraded?'语义降级 · 词面兜底':anySem?'语义 + 词面命中':'词面 / 关系命中'}</span></div>${btn('收起','closePulse',{},'slim')}</div>
    <small>试查问题：${h(prose(q,56))}（仅试查，不写入对话或回执）</small>
    <div class="pulse-stages">
      <div class="p-stage ok"><b>① 召回</b>${hits.length} 颗星</div>
      <div class="p-stage ${semStage.cls}"><b>② 语义</b>${h(semStage.t)}</div>
      <div class="p-stage ${shieldStage.cls}"><b>③ 护盾</b>${h(shieldStage.t)}</div>
      <div class="p-stage ${matchedReceipts?'ok':''}"><b>④ 实盘回执</b>${matchedReceipts?matchedReceipts+' 条有交付':'仅试查'}</div>
    </div>
    ${hitRows||'<small class="muted">本次未命中星点，可尝试更换关键词或检查语义设置。</small>'}
    <div class="actions">${(stats.degraded||!anySem)?btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:'atlas'},'slim primary'):''}${btn('前往完整回执页','page','recall','slim')}</div>`;
  hud.hidden=false;
  const det=this.$('#detail');
  hud.classList.toggle('shifted',!!det&&!det.hidden);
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
      }catch(e){if(signal.aborted)return;if(e?.authExpired){this.recoverAuth(e);return}}
    }
    schedule();
  };
  signal.addEventListener('abort',()=>clearTimeout(poll),{once:true});schedule();
  if(!g.nodes.length){info.textContent='没有符合筛选条件的星点';return}
  const key='hui.map.3:'+(this.atlasMode==='orrery'?'orrery:':'')+this.catalog.epoch+':'+this.library+':'+this.space,stored=local(key,{});
  const safeView=v=>v&&Number.isFinite(v.rx)&&Number.isFinite(v.ry)&&Number.isFinite(v.zoom)&&v.zoom>=0.35&&v.zoom<=3.4?v:null;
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
  let orreryRings=[];
  this.release=()=>{
    clearInterval(watch);clearTimeout(timer);save();
    for(const r of orreryRings){r.geometry?.dispose?.();r.material?.dispose?.();}
    orreryRings=[];
    scene?.dispose();worker?.terminate();this.scene=null;
  };
  let orreryMeta=null;
  if(!g.path){
    const regions=g.regions.filter(r=>r.ids.length);
    if((this.atlasMode||'galaxy')==='orrery'){
      orreryMeta=computeOrreryLayout(g.nodes,regions);
      g.positions=orreryMeta.positions;
    }else{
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
  }
  const pick=async node=>{
    if(node.virtual)return this.action('region',{region:node.regionKey||''});
    m.focus=node.id;m.detail=true;scene.setFocus(node.id);save();await this.inspect(node.id);
  };
  try{
    if(m.flat)throw Error('低负载模式');
    scene=this.scene=new Scene3D(el,{onPick:node=>this.run(null,()=>pick(node)),onBlank:()=>{if(this.map.detail)this.action("closeDetail",{})},onNodeMoved:changed});
    scene.manualPos=new Map((this.atlasMode||'galaxy')==='orrery'?[]:(stored.positions||[]));
    scene.setData(g);if(!g.path){const v=safeView(m.view)||safeView(stored.view);if(v)scene.setView(v)}
    scene.reducedMotion=scene.reducedMotion||normalizeTheme(this.theme)==='simple';
    scene.auto=!!this.atlasSpin&&!scene.reducedMotion;
    if(scene.nebulas&&orreryMeta)scene.nebulas.visible=false;
    if(orreryMeta&&typeof THREE!=='undefined'&&scene.group){
      for(const ob of orreryMeta.orbits){
        const pts=[];
        for(let k=0;k<72;k++){
          const ang=k/72*Math.PI*2;
          let x=Math.cos(ang)*ob.orbitR,y=0,z=Math.sin(ang)*ob.orbitR;
          const cx=Math.cos(ob.tiltX),sx=Math.sin(ob.tiltX);
          let y1=y*cx-z*sx,z1=y*sx+z*cx;
          const cz=Math.cos(ob.tiltZ),sz=Math.sin(ob.tiltZ);
          pts.push(new THREE.Vector3(x*cz-y1*sz,x*sz+y1*cz,z1));
        }
        const geo=new THREE.BufferGeometry().setFromPoints(pts);
        const mat=new THREE.LineBasicMaterial({color:ob.color,transparent:true,opacity:.48});
        const loop=new THREE.LineLoop(geo,mat);
        scene.group.add(loop);orreryRings.push(loop);
      }
    }
    delete m.view;
    el.addEventListener('pointerup',changed);el.addEventListener('wheel',changed,{passive:true});
    info.textContent=g.nodes.length+' 颗星 · '+((this.atlasMode||'galaxy')==='orrery'?'恒星旋绕系':'3D 旋转星海')+(g.refresh?.mode==='delta'?' · 增量更新':'')+(!g.path&&g.edges.length>1800?' · 连线抽样':'');
    el.dataset.ready='webgl';
    el.dataset.count=String(g.nodes.length);
    if(m.down)info.textContent+=' · 自动降档';
    const canvas=scene.canvas;
    canvas.addEventListener('webglcontextlost',()=>reduce('图形上下文丢失'),{signal});
    let frames=canvas.huiFrames||0,last=performance.now();
    watch=setInterval(()=>{
      const end=performance.now(),next=canvas.huiFrames||0,dt=end-last;
      const slow=(next-frames)*1000/dt<(scene.reducedMotion?5:12);
      const mem=performance.memory;
      const pressure=mem&&mem.usedJSHeapSize>mem.jsHeapSizeLimit*.8;
      const visible=!document.hidden&&el.getClientRects().length&&dt<10000;
      low=visible&&(slow||pressure)?low+1:0;
      last=end;frames=next;
      if(low>=3&&!scene.dragNode&&!scene.dragging){
        if(scene.renderer.getPixelRatio()>1){scene.renderer.setPixelRatio(1);low=0}
        else reduce('绘制负载过高');
      }
    },5000);
  }catch(e){
    scene?.dispose();this.scene=scene=null;
    if(!m.flat&&g.nodes.length>1000&&!editing&&!g.path)return reduce('图形初始化失败');
    info.textContent='轻量绘制 · 拖动旋转，滚轮缩放，点击查看';
    el.dataset.ready='2d';
    const canvas=document.createElement('canvas');el.append(canvas);
    const ctx=canvas.getContext('2d'),nodes=g.nodes.slice(0,1000),pos=new Map();
    const cloud=nodes.map((n,i)=>{
      const r=150*Math.sqrt((i+1)/nodes.length),a=i*2.4;
      return g.positions?.length>=i*3+3?Array.from(g.positions.slice(i*3,i*3+3)):[r*Math.cos(a),r*Math.sin(a),60*Math.cos(i)];
    });
    const radius=Math.max(1,...cloud.map(p=>Math.hypot(...p)));
    const colors=new Map(g.regions.flatMap(r=>r.ids.map(id=>[id,r.color])));
    let yaw=.52,tilt=.34,zoom=1,drag,loop;
    const draw=()=>{
      const w=canvas.width=el.clientWidth,h=canvas.height=el.clientHeight;
      if(!w||!h)return;
      const project=([x,y,z])=>{
        const q=x*Math.cos(yaw)+z*Math.sin(yaw),d=z*Math.cos(yaw)-x*Math.sin(yaw);
        const k=Math.min(w,h)*.41*zoom/(radius-.18*d);
        return [w/2+q*k,h/2-(y*Math.cos(tilt)-d*Math.sin(tilt))*k,3+d/radius];
      };
      nodes.forEach((n,i)=>pos.set(n.id,project(cloud[i])));
      for(const {orbitR,tiltX,tiltZ,color} of orreryMeta?.orbits||[]){
        ctx.beginPath();
        for(let i=0;i<=72;i++){
          const a=i*Math.PI/36,x=Math.cos(a)*orbitR,z=Math.sin(a)*orbitR,y=-z*Math.sin(tiltX);
          const [u,v]=project([x*Math.cos(tiltZ)-y*Math.sin(tiltZ),x*Math.sin(tiltZ)+y*Math.cos(tiltZ),z*Math.cos(tiltX)]);
          ctx.lineTo(u,v);
        }
        ctx.globalAlpha=.45;ctx.strokeStyle=color;ctx.stroke();
      }
      ctx.globalAlpha=1;ctx.strokeStyle='#8dbddd39';ctx.beginPath();
      for(const e of g.edges)if(pos.has(e.src)&&pos.has(e.dst)){
        const [x,y]=pos.get(e.src),[u,v]=pos.get(e.dst);ctx.moveTo(x,y);ctx.lineTo(u,v);
      }
      ctx.stroke();
      for(const [id,[x,y,r]] of pos){
        ctx.beginPath();ctx.arc(x,y,id===m.focus?6:r,0,Math.PI*2);ctx.fillStyle=colors.get(id)||'#75cfff';ctx.fill();
      }
      if(orreryMeta){
        const glow=ctx.createRadialGradient(w/2,h/2,0,w/2,h/2,36);
        glow.addColorStop(0,'#fffbe2');glow.addColorStop(.23,'#ffc66c');glow.addColorStop(1,'#f6991800');
        ctx.fillStyle=glow;ctx.fillRect(w/2-36,h/2-36,72,72);
      }
    };
    canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,yaw,tilt}};
    canvas.onpointermove=e=>{if(drag){yaw=drag.yaw+(e.clientX-drag.x)*.007;tilt=drag.tilt+(e.clientY-drag.y)*.007;draw()}};
    canvas.onpointercancel=()=>{drag=null};
    canvas.onpointerup=e=>{
      const moved=!drag||Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>5;drag=null;
      if(moved)return;
      let nearest,dist=13;
      for(const [id,[x,y]] of pos){
        const d=Math.hypot(e.offsetX-x,e.offsetY-y);
        if(d<dist){dist=d;nearest=id}
      }
      if(nearest){m.focus=nearest;m.detail=true;draw();this.run(null,()=>this.inspect(nearest))}
      else if(m.detail)this.action('closeDetail',{});
    };
    canvas.onwheel=e=>{e.preventDefault();zoom=Math.min(5,Math.max(.35,zoom*Math.exp(-e.deltaY*.001)));draw()};
    const resize=new ResizeObserver(draw);resize.observe(el);
    loop=setInterval(()=>{if(!document.hidden&&!drag&&this.atlasSpin&&normalizeTheme(this.theme)!=='simple'){yaw+=.004;draw()}},80);
    signal.addEventListener('abort',()=>{resize.disconnect();clearInterval(loop)},{once:true});
    draw();
  }
  const focus=g.nodes.find(x=>x.id===(m.focus||stored.focus))||g.nodes[0];
  m.focus=focus.id;this.rows=[focus];
  await this.inspect(focus.id,false);
  this.renderPulseHud();
};
Desk.prototype.change=async function(op,data,formEl){
  const isRestoreAttention=op==='attention'&&!!data?._restoring;
  const expectedBase=op==='attention'?(data?._expectedBase||(this.info?.attention?{...this.info.attention}:null)):null;
  const expectedResBase=op==='config'&&data?.global&&this.info?.cfg?.resources?{...this.info.cfg.resources}:null;
  const expectedRev=op==='attention'?(data._expectedRev??this.info?.rev?.attention)
    :op==='config'?this.info?.rev?.[data.global?'global':'config']:undefined;
  const reqData=op==='attention'?{goals:!!data.goals,context:!!data.context,cards:!!data.cards,preferences:!!data.preferences}
    :op==='config'?{...data}:data;
  if(expectedRev)reqData.expectedRev=expectedRev;
  const warnData=op==='attention'&&expectedBase?{...reqData,diffText:describeAttentionDiff(expectedBase,reqData).join('\n')}
    :op==='config'&&data?.global&&expectedResBase&&data.patch?.resources?{...reqData,diffText:describeResDiff(expectedResBase,data.patch.resources).join('\n')||'（无参数变更）'}
    :reqData;
  const targetLib=this.library,targetSpace=this.space;
  const direct=op==='attention'&&expectedRev;
  if(!direct&&['adapt','service','save-copy','lifecycle','import-review','withdraw-document','withdraw-capture','collect','review-link','catalogue','explore','topic-label','attention','approve','undo','replay','revert','rebuild','fill-vectors','config','permit','revoke','controls','undoCard','provider','offer','withdraw','borrow','reindex','stop-skill'].includes(op)&&!confirm(this.warning(op,warnData)))return;
  if(op==='config'){
    const label=data.reset==='undo'?(data.global?'撤销物理库资源配置':'撤销空间配置'):data.reset?'恢复默认配置':(data.global?'保存物理库资源参数':'保存参数配置');
    if(this.library!==targetLib||this.space!==targetSpace){this.notice('当前库或空间已切换，已取消写入',true);return}
    // 表单草稿由服务端在写事务内校验，避免预读刷新把输入覆盖掉。
    if(data.global&&expectedResBase&&(!formEl||!expectedRev)){
      this.notice('正在核对本库最新资源设置…');
      const latest=await this.req('summary');
      if(this.library!==targetLib||latest.id!==targetSpace||!sameResources(latest.cfg?.resources,expectedResBase)){
        const intended=data.patch?.resources?describeResDiff(expectedResBase,data.patch.resources):[];
        this.banner={tone:'warn',library:this.library,space:latest.id,
          title:data.reset==='undo'?'本库资源设置已被另行修改，已取消撤销（未写入）':'检测到其他窗口已修改本库资源设置，本次未写入（避免覆盖）',
          body:`服务端当前最新生效：${describeResState(latest.cfg?.resources)}。${data.reset==='undo'?'为避免误撤他人改动，本次未执行撤销。':'您原本计划修改：'+(intended.length?intended.join('；'):'资源参数')+'。'}已重新读取最新配置，请核对后再决定是否重新提交。`};
        await this.refresh();
        this.notice('资源设置已被另行修改，本次未写入，已重新读取最新配置',true);
        return;
      }
    }
    let result;
    try{
      this.notice('正在保存…');
      result=await this.req(op,reqData);
    }catch(e){
      if(e?.authExpired||e?.serverRejected)throw e;
      this._lastWriteOutcome=null;
      this._pendingWrite={kind:'config_uncertain',op:'config',global:!!data.global,label,uncertain:true,errorMsg:e.message,knownSummary:`原${label}请求未收到确定响应（${e.message}），结果未确认`,library:targetLib,space:targetSpace};
      const ok=await this.refresh();
      const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
      if(outcome==='config_uncertain_checked')this.notice(`${label}结果未确认，已只读核对当前实际设置（未自动重发）`,true);
      else if(outcome==='uncertain_auth_expired')this.notice(`${label}结果未确认，核实时授权已失效并已切换只读（未自动重发）`,true);
      else this.notice(`${label}结果未确认，且核对当前设置失败（未自动重发）`,true);
      return;
    }
    const r=result?.resources;
    const knownSummary=data.global&&r?`服务端已写入物理库资源参数（${describeResState(r)}）`:'服务端已保存参数配置';
    this._lastWriteOutcome=null;
    this._pendingWrite={kind:'config',op:'config',global:!!data.global,label,rev:result?.rev,written:r?{...r}:null,knownSummary,library:targetLib,space:targetSpace};
    const ok=await this.refresh();
    const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
    if(outcome==='readback_auth_expired')this.notice(`${label}请求已成功，但刷新时授权已失效，已切换为只读（无需重复提交）`,true);
    else if(outcome==='concurrent_config_drift')this.notice(`${label}已保存，但回读发现当前设置已再次变化，已按最新值展示`,true);
    else if(outcome==='readback_failed'||!ok)this.notice(`${label}请求已成功，但回读实际值失败，未自动重发`,true);
    else this.notice(`${label}已生效并回读核实`);
    return;
  }
  if(op==='fill-vectors'||op==='rebuild'){
    const label=op==='fill-vectors'?'补齐缺失向量':'全量重建当前空间向量';
    let result;
    try{
      this.notice('正在处理本空间向量索引…');
      result=await this.req(op,reqData);
    }catch(e){
      if(e?.authExpired||e?.serverRejected)throw e;
      this._lastWriteOutcome=null;
      this._pendingWrite={kind:'vectors_uncertain',op,label,uncertain:true,errorMsg:e.message,knownSummary:`原${label}请求未收到确定响应（${e.message}），结果未确认`,library:targetLib,space:targetSpace};
      await this.refresh();
      const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
      if(outcome==='vectors_uncertain_checked')this.notice(`${label}结果未确认，已只读核对当前覆盖（切勿重复触发）`,true);
      else if(outcome==='uncertain_auth_expired')this.notice(`${label}结果未确认，核实时授权已失效并已切换只读（未自动重发）`,true);
      else this.notice(`${label}结果未确认，且核对覆盖失败（未自动重发）`,true);
      return;
    }
    const knownSummary=op==='fill-vectors'
      ?`已完成补齐：复用 ${result.reused??0} 条、新生成 ${result.generated??0} 条（当前代次共 ${result.done??0} 条）`
      :`已完成重建：重新计算 ${result.done??0} 条`;
    this._lastWriteOutcome=null;
    this._pendingWrite={kind:'vectors',op,label,knownSummary,library:targetLib,space:targetSpace};
    const ok=await this.refresh();
    const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
    if(outcome==='readback_auth_expired')this.notice(`${label}已成功，但刷新覆盖时授权已失效，已切换为只读`,true);
    else if(outcome==='readback_failed'||!ok)this.notice(`${label}已成功，但刷新覆盖失败，未自动重发`,true);
    else this.notice(knownSummary);
    return;
  }
  if(op==='attention'){
    if(this.library!==targetLib||this.space!==targetSpace){
      this.lastAttentionChange=null;
      this.notice('当前库或空间已切换，已取消写入',true);
      return;
    }
    if(!expectedRev){
      this.notice('正在核对最新设置…');
      const latest=await this.req('summary');
      if(this.library!==targetLib||latest.id!==targetSpace||(expectedBase&&!sameAttention(latest.attention,expectedBase))){
        this.lastAttentionChange=null;
        const intended=describeAttentionDiff(expectedBase,reqData);
        this.banner={tone:'warn',library:this.library,space:latest.id,
          title:isRestoreAttention?'参考范围已被另行修改，已取消恢复（未写入）':'检测到其他窗口已修改参考范围，本次未写入（避免覆盖）',
          body:`服务端当前最新设置：${describeAttentionState(latest.attention)}。您原本计划修改：${intended.length?intended.join('；'):'参考范围'}。已重新读取最新设置，请核对后再决定是否重新提交。`};
        await this.refresh();
        this.notice('设置已被另行修改，本次未写入，已重新读取最新配置',true);
        return;
      }
    }
    this.notice('正在保存…');
    const result=await this.req(op,reqData);
    this._lastWriteOutcome=null;
    this._pendingWrite={kind:'attention',op:'attention',label:'参考范围保存',knownSummary:'参考范围已写入服务端',library:targetLib,space:targetSpace,before:expectedBase,written:{...result},isRestore:isRestoreAttention};
    const ok=await this.refresh();
    const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
    if(outcome==='readback_auth_expired')this.notice('保存请求已成功，但读取状态时授权已失效，已切换为只读',true);
    else if(outcome==='concurrent_drift')this.notice('提交后设置已再次变化，已按最新值展示',true);
    else if(outcome==='readback_failed'||!ok)this.notice('保存请求已成功，但回读核实失败，未自动重发',true);
    else if(outcome==='restored')this.notice('已恢复上一组参考范围');
    else if(outcome==='unchanged')this.notice('参考范围已核实（无变更）');
    else this.notice('参考范围已保存并核实');
    return;
  }
  if(['approve','reject','undo'].includes(op)){
    const opLabel={approve:'方案审核执行',undo:'方案撤销',reject:'方案驳回'}[op];
    let result;
    try{
      this.notice('正在处理…');
      result=await this.req(op,reqData);
    }catch(e){
      if(e?.authExpired)throw e;
      const targetId=data?.target,resultId=data?.resultId;
      if(!e?.serverRejected){
        // 写入响应在途中丢失或上游返回 5xx（非服务端明确业务拒绝）：通过 refresh 统一只读按 ID 核实状态，绝不自动重发，标题/正文/短提示同口径
        this._lastWriteOutcome=null;this._lastWriteDetail='';
        this._pendingWrite={
          kind:'plan_uncertain',op,label:opLabel,uncertain:true,errorMsg:e.message,
          knownSummary:`原${opLabel}请求未收到确定响应（${e.message}），结果未知`,
          plan:{id:data?.id,target:targetId,resultId,kind:data?.kind},
          library:targetLib,space:targetSpace
        };
        const ok=await this.refresh();
        const outcome=this._lastWriteOutcome,detailSt=this._lastWriteDetail;
        this._lastWriteOutcome=null;this._lastWriteDetail='';
        if(outcome==='uncertain_confirmed')this.notice(`${opLabel}原响应未达，已核实当前状态为「${detailSt}」（未自动重发）`,true);
        else if(outcome==='uncertain_auth_confirmed')this.notice(`${opLabel}原响应未达且授权已失效，只读核实当前为「${detailSt}」（未自动重发）`,true);
        else if(outcome==='uncertain_auth_expired')this.notice(`${opLabel}结果未知，核实时授权已失效并已切换只读（未自动重发）`,true);
        else if(outcome==='uncertain_out_of_range')this.notice(`${opLabel}结果未知（不在最近 80 条列表中，未自动重发）`,true);
        else this.notice(`${opLabel}结果未知，核实当前状态失败（未自动重发）`,true);
        return;
      }
      const inspectBtns=op==='undo'&&resultId&&resultId!==targetId
        ?btn('查看更正后的新记录（可能已有后续修改）','inspectPlanTarget',{id:resultId},'slim primary')+btn('查看原记录','inspectPlanTarget',{id:targetId},'slim')
        :(targetId?btn('查看目标最新状态','inspectPlanTarget',{id:targetId},'slim primary'):'');
      this.banner={tone:'warn',library:targetLib,space:targetSpace,
        title:`${opLabel}被拒：${e.message}`,
        body:(op==='undo'?'对象或更正产生的新记录可能已有后续修改，服务端已拒绝撤销（不能强行回退）。请分别核对新旧记录最新状态后再决定下一步。':'当前方案未满足执行条件（如过期、对象版本已变或反思已暂停），未对记录做任何修改。'),
        actions:inspectBtns+btn('刷新方案列表','refresh',{},'slim')};
      await this.refresh();
      this.notice(`${opLabel}被拒：${e.message}`,true);
      return;
    }
    this._lastWriteOutcome=null;
    const knownSummary=op==='approve'
      ?(result?.kind==='correct'&&result.result?.id?`服务端已执行更正（新记录 ${result.result.id.slice(0,8)} v${result.result.version}）`:'服务端已返回方案执行成功')
      :op==='undo'?'服务端已返回撤销成功':'服务端已返回驳回成功';
    this._pendingWrite={kind:'plan',op,label:opLabel,knownSummary,plan:result,library:targetLib,space:targetSpace};
    const ok=await this.refresh();
    const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
    if(outcome==='readback_auth_expired')this.notice(`${opLabel}请求已成功，但读取状态时授权已失效，已切换为只读`,true);
    else if(outcome==='concurrent_plan_drift')this.notice(`${opLabel}已成功，但最新队列状态已变化，已按最新值展示`,true);
    else if(outcome==='plan_out_of_range')this.notice(`${opLabel}已成功，但该方案不在最近 80 条列表中`,true);
    else if(outcome==='readback_failed'||!ok)this.notice(`${opLabel}请求已成功，但刷新最新状态失败，未自动重发`,true);
    else this.notice({approve:'审核已通过，修改已执行',undo:'已撤销执行',reject:'已驳回该方案'}[op]);
    return;
  }
  this.notice('正在处理…');
  const result=await this.req(op,reqData);
  let msg='已保存';
  if(op==='goal'){
    const libName=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
    this.selectedId=result.id;this.focusId=result.id;
    const goalsOn=!!this.info?.attention?.goals;
    const bodyLen=(result.body||'').length;
    const tooLong=bodyLen>360;
    if(!goalsOn){
      this.banner={tone:'warn',library:this.library,space:this.space,title:`目标已保存至 ${libName} / ${this.info.name}（v${result.version} · 自动参考已暂停）`,body:`目标已保存并可随时查看，但当前空间「长期目标参考」已暂停，暂不会自动进入相关任务参考。${tooLong?`另：正文为 ${bodyLen} 字（超过 360 字自动参考上限），即使开启参考也不会自动带入，建议精简至 360 字以内。`:'如需在相关任务中参考，请在「对话参考范围与偏好控制」中开启「长期目标参考」。'}注意：此操作不会创建定时任务或自动执行任务。`,actions:btn('查看这条目标','inspect',{id:result.id},'slim primary')};
      msg='目标已保存，自动参考已暂停';
    }else if(tooLong){
      this.banner={tone:'warn',library:this.library,space:this.space,title:`目标已保存至 ${libName} / ${this.info.name}（v${result.version} · 超 360 字，暂不自动参考）`,body:`目标已保存（当前 ${bodyLen} 字），但自动参考仅纳入正文不超过 360 字的活跃目标；如需相关任务自动参考，建议精简至 360 字以内后另建新目标并归档本条。注意：此操作不会创建定时任务或自动执行任务。`,actions:btn('查看这条目标','inspect',{id:result.id},'slim primary')};
      msg='目标已保存（超 360 字，暂不自动参考）';
    }else{
      this.banner={tone:'ok',library:this.library,space:this.space,title:`目标已保存至 ${libName} / ${this.info.name}（v${result.version} · 可参与相关任务参考）`,body:'当前空间「长期目标参考」已开启，且本条满足活跃状态与 360 字长度条件；仅在任务相关且位于最近 20 条活跃目标及预算内时作为参考线索（已保存不等于已进入对话）。注意：此操作不会创建定时任务或自动执行任务。',actions:btn('查看这条目标','inspect',{id:result.id},'slim primary')};
      msg='目标已保存，可参与相关任务参考';
    }
  }
  if(op==='undoCard'){
    this.selectedId=result.id;this.focusId=result.id;
    this.banner={tone:'ok',library:this.library,space:this.space,title:`已撤销主题卡提炼（当前状态：${STATUS_TEXT[result.status]||result.status}）`,body:'原记忆保持不变，该主题卡已按上一版本或归档处理。'};
    msg='已撤销主题卡提炼';
  }
  if(op==='distill'){
    const libName=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
    this.cardDraft=null;
    this.selectedId=result.id;this.focusId=result.id;
    const cardOn=!!(this.info?.attention?.cards&&this.info?.attention?.context);
    const approveCardBtn=result.status==='pending'?btn('原地核准此卡','inboxSingle',{id:result.id,version:result.version,action:'approve-card'},'slim primary'):'';
    const actHtml=approveCardBtn+btn('查看这张主题卡','inspect',{id:result.id},result.status==='pending'?'slim':'slim primary')+btn('撤销提炼','undoCard',{id:result.id,version:result.version},'slim');
    this.banner={tone:result.status==='pending'||!cardOn?'warn':'ok',library:this.library,space:this.space,
      title:`主题卡已提炼至 ${libName} / ${this.info.name}（v${result.version} · ${STATUS_TEXT[result.status]||result.status}）`,
      body:`主题「${prose(result.claim,60)}」已汇总 ${result.evidence?.length||0} 条本地依据。${result.status==='pending'?'当前处于待核状态，可核对完整依据后点下方「原地核准此卡」使其生效。':cardOn?'相关任务检索时可参考此卡（已保存不等于已进入对话，实际装入可在注入追踪核对）。':'当前空间「主题卡参考」或「相关记忆参考」已暂停，卡片已保存但暂不自动进入参考。'}`,
      actions:actHtml};
    msg=result.status==='pending'?'主题卡已存为待核':'主题卡已提炼并生效';
  }
  if(op==='diary-schedule')msg=result.state;
  if(op==='save-copy')msg='已完成本库备份并校验 '+result.count+' 个文件';
  if(op==='catalogue')msg=result.name+' '+result.version+' · '+result.license+' · '+result.decision+'。未执行或安装代码。';
  if(op==='suggest-links'){this.page='links';this.filter={};msg='已检查相关记忆，待核线索 '+result.count+' 条'}
  if(op==='provider-test')msg='本机模型可用 · '+result.model+' · '+result.digest.slice(0,10);
  if(op==='proposal'){
    const pid=result?.id?('（方案 '+result.id.slice(0,8)+'）'):'';
    this.focusPlanId=result?.id||null;
    this.banner={tone:'warn',library:this.library,space:this.space,title:'已提交，待审核'+pid,body:'该更正或确认尚未生效。已为您定位到下方审核队列中的对应方案，核对无误后点击「审核并执行」使其生效，执行后无后续修改时支持撤销。'};
    msg='已提交，待审核';this.page='reflection';
  }
  if(op==='withdraw-document'){
    this.selectedId=data.id;this.focusId=data.id;
    const wBanner={tone:'warn',library:targetLib,space:targetSpace,title:`已撤回外部原文（v${data.version} 已归档）`,body:'该原文及其派生的片段、结论均已失效，不再作为可用依据。撤回不会物理删除历史留痕，归档资料也不可直接改写或一键恢复。',actions:btn('查看归档原文','inspect',{id:data.id},'slim')};
    this._lastWriteOutcome=null;
    this._pendingWrite={kind:'withdraw-document',op:'withdraw-document',label:'外部原文撤回',knownSummary:`服务端已归档撤回该外部原文（v${data.version}）`,library:targetLib,space:targetSpace,banner:wBanner};
    const ok=await this.refresh();
    const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
    if(outcome==='readback_auth_expired')this.notice('撤回请求已成功（原文已归档），但刷新列表时授权已失效，已切换为只读',true);
    else if(outcome==='readback_failed'||!ok)this.notice('撤回请求已成功（原文已归档），但刷新列表失败，未自动重发',true);
    else this.notice('已撤回外部原文（归档）');
    return;
  }
  if(op==='model-test')msg='已通过连接验证';
  if(op==='remember'){
    const it=result.item,libName=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
    this.selectedId=it.id;this.focusId=it.id;
    const canProbe=!it.conflict&&it.status!=='pending';
    const actHtml=btn('查看这条记录','inspect',{id:it.id},'slim primary')+(canProbe?btn('试查这条记忆','openProbe',{id:it.id,version:it.version,q:safeQuery(it)},'slim'):'');
    if(result.duplicate){
      this.banner={tone:'ok',library:this.library,space:this.space,title:'已复用现有记录（未重复创建）',body:`${libName} / ${this.info.name} 已有相同有效记录（v${it.version}），已直接复用。`,actions:actHtml};
      msg='存在相同记录，已复用';
    }else if(it.conflict){
      this.banner={tone:'warn',library:this.library,space:this.space,title:'已存为「冲突待核」（未替换旧记录）',body:`检测到 ${libName} / ${this.info.name} 已有同主张有效记录，新建议不会悄悄覆盖旧值。请先点「查看这条记录」核对旧记录，再决定更正原记录或归档冲突项。`,actions:actHtml};
      msg='已存为冲突待核，未替换旧记录';
    }else if(it.status==='pending'){
      this.banner={tone:'warn',library:this.library,space:this.space,title:'已存为「待核」状态',body:`已写入 ${libName} / ${this.info.name}（v${it.version}），待核记录暂不参与常规检索，请点「查看这条记录」提交确认方案。`,actions:actHtml};
      msg='已存为待核，需审核后生效';
    }else if(it.kind==='preference'&&(!this.info?.attention?.preferences||!this.info?.attention?.context)){
      const byCtx=!!this.info?.attention?.preferences&&!this.info?.attention?.context;
      this.banner={tone:'warn',library:this.library,space:this.space,title:`偏好已保存至 ${libName} / ${this.info.name}（v${it.version} · ${byCtx?'随总开关暂不自动参考':'自动参考已暂停'}）`,body:`记录已保存且可随时手动查找或试查；因当前空间${byCtx?'「相关记忆参考」总开关已关闭':'「偏好参考」已暂停'}，助手暂不会自动将其作为偏好类参考。如需开启，请前往「大脑」调整。`,actions:actHtml+btn('前往大脑调整参考','page','brain','slim')};
      msg=byCtx?'偏好已保存，当前暂不自动参考':'偏好已保存，自动参考已暂停';
    }else{
      this.banner={tone:'ok',library:this.library,space:this.space,title:`已保存至 ${libName} / ${this.info.name}（v${it.version} · 已保存，可参与检索）`,body:'记录已保存且可手动查找或试查；相关任务检索时将按相关性参考这条记忆（已保存不等于已进入对话）。可直接点下方「试查这条记忆」验证能否找到。',actions:actHtml};
      msg='记忆已保存';
    }
  }
  if(op==='reflect')msg=result.stopped?'本次未执行，请查看暂停或限频状态':'已分析 '+result.processed+' 条事件，生成 '+result.pending.length+' 个方案';
  if(op==='connection')msg='连接成功 · '+result.dimensions+' 维 · '+Math.round(result.ms)+' ms';
  if(op==='docs'){
    const files=data.files||[];
    if(result.length===1){
      const r0=result[0];
      if(!r0.ok){
        const f=this.$('form[data-op="docs"]');
        const errEl=f?.querySelector?.('.form-error');
        const srcText=files[0]?.source||'';
        let existingId=this._docUpdateLock&&this._docUpdateLock.source===srcText?this._docUpdateLock.id:this.rows?.find(x=>x.kind==='document'&&x.zone==='external'&&x.source===srcText)?.id||null;
        let existingVer=null;
        if(!existingId&&srcText){
          try{
            const found=await this.req('list',{group:'docs',status:'document',q:srcText.slice(0,200),page:0});
            const exact=(found.rows||[]).filter(x=>x.kind==='document'&&x.zone==='external'&&x.source===srcText);
            const live=exact.filter(x=>x.status!=='archived');
            const pick=live.length===1?live[0]:exact.length===1?exact[0]:null;
            if(pick){existingId=pick.id;existingVer=pick.version;}
          }catch(le){if(le?.authExpired)throw le;}
        }
        if(errEl){
          const guide=existingId
            ?`<div class="actions" style="margin-top:6px">${btn('查看当前版本资料'+(existingVer?'（v'+existingVer+'）':''),'inspect',{id:existingId},'slim primary')}</div>`
            :`<small>未能按当前视图唯一定位该来源资料；已保留草稿，请在下方资料列表按「原始文档」筛选来源编号查看当前版本号（不要刷新页面）。</small>`;
          errEl.innerHTML=`<div>提交未写入：${h(r0.error||'导入失败')}。已保留您当前的输入，不会静默覆盖。</div>${guide}`;
          errEl.hidden=false;
        }
        this.notice('导入未写入：'+r0.error,true);
        return;
      }
      this._docUpdateSourceId=null;this._docUpdateLock=null;
      this.selectedId=r0.id;this.focusId=r0.id;
      const safeSrc=prose(files[0]?.source||'',80);
      let dBanner,knownSummary,okMsg;
      if(r0.duplicate){
        dBanner={tone:'ok',library:targetLib,space:targetSpace,title:`未新建（与现有资料一致 · v${r0.version}）`,body:`来源「${safeSrc}」已有完全相同的标题与正文，已直接复用 v${r0.version}，未重复创建。`,actions:btn('查看这份资料','inspect',{id:r0.id},'slim primary')};
        knownSummary=`来源「${safeSrc}」内容与现有 v${r0.version} 一致，未新建`;
        okMsg='资料内容相同，未新建';
      }else{
        const isUpdate=r0.version>1;
        dBanner={tone:'ok',library:targetLib,space:targetSpace,title:`${isUpdate?'已更新同来源资料至 v'+r0.version:'已导入外部资料 · v'+r0.version}`,body:`来源「${safeSrc}」共切分 ${r0.parts} 段：新增/变更 ${r0.changed} 段、保留 ${r0.kept} 段、移出归档 ${r0.removed} 段，规则提炼 ${r0.facts} 条结论。${isUpdate?'如需核对已失效的旧结论或对比新旧版本，请打开资料详情或前往「资料」列表核对（失效结论不再作为有效星点保留在当前星图）。':''}`,actions:btn('查看这份资料','inspect',{id:r0.id},'slim primary')+btn('在星图查看','page','atlas','slim')};
        knownSummary=`来源「${safeSrc}」已${isUpdate?'更新至':'导入为'} v${r0.version}（变更 ${r0.changed} / 保留 ${r0.kept} / 移出 ${r0.removed}）`;
        okMsg=isUpdate?'已更新同来源资料至 v'+r0.version:'资料已导入（v'+r0.version+'）';
      }
      this._lastWriteOutcome=null;
      this._pendingWrite={kind:'docs',op:'docs',label:'资料导入/更新',knownSummary,library:targetLib,space:targetSpace,banner:dBanner};
      const ok=await this.refresh();
      const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
      if(outcome==='readback_auth_expired')this.notice('资料写入已成功，但刷新时管理授权已失效，已切换为只读（无需重复提交）',true);
      else if(outcome==='readback_failed'||!ok)this.notice('资料写入已成功，但刷新列表失败，未自动重发',true);
      else this.notice(okMsg);
      return;
    }else{
      const okNew=result.filter(x=>x.ok&&!x.duplicate);
      const okDup=result.filter(x=>x.ok&&x.duplicate);
      const failed=result.filter(x=>!x.ok);
      const firstOk=result.find(x=>x.ok);
      if(firstOk){this.selectedId=firstOk.id;this.focusId=firstOk.id;}
      const rowsDesc=result.map((x,i)=>{
        const nm=prose(files[i]?.source||files[i]?.title||('第 '+(i+1)+' 份'),80);
        if(x.ok&&x.duplicate)return `• ${nm}：重复未新建（复用 v${x.version}）`;
        if(x.ok)return `• ${nm}：导入成功（v${x.version} · 变更 ${x.changed} / 保留 ${x.kept} / 移出 ${x.removed} · 提炼 ${x.facts} 条）`;
        return `• ${nm}：失败（${x.error}）— 请单份核对版本或内容后重传，无需整批重发`;
      }).join('\n');
      const bBanner={tone:failed.length?'warn':'ok',library:targetLib,space:targetSpace,
        title:`批量导入完成：成功 ${okNew.length} 份 · 重复未新建 ${okDup.length} 份 · 失败 ${failed.length} 份`,
        body:rowsDesc,actions:firstOk?btn('查看已导入资料','inspect',{id:firstOk.id},'slim primary'):''};
      const knownSummary=`批量导入已完成（成功 ${okNew.length} 份、重复 ${okDup.length} 份、失败 ${failed.length} 份）`;
      this._lastWriteOutcome=null;
      this._pendingWrite={kind:'docs',op:'docs',label:'批量资料导入',knownSummary,library:targetLib,space:targetSpace,banner:bBanner};
      const ok=await this.refresh();
      const outcome=this._lastWriteOutcome;this._lastWriteOutcome=null;
      if(outcome==='readback_auth_expired')this.notice('批量资料写入已完成，但刷新时授权已失效，已切换为只读（无需重复提交）',true);
      else if(outcome==='readback_failed'||!ok)this.notice('批量资料写入已完成，但刷新列表失败，未自动重发',true);
      else this.notice(`批量导入：成功 ${okNew.length}，重复 ${okDup.length}，失败 ${failed.length}`);
      return;
    }
  }
  if(op==='deep')msg='提炼 '+result.cards.length+' 张卡，需复核 '+result.issues.length+' 条';
  if(op==='create'){this.space=result.id;this.map={};this.filter={}}
  if(op==='feedback'&&!result.saved)msg='本任务已反馈，不重复计入';
  await this.refresh();this.notice(msg);
};
Desk.prototype.renderCardPicker=function(){
  const draft=this.cardDraft||(this.cardDraft={ids:[],items:new Map(),candidates:[]});
  const countEl=this.$('#card-pick-count'),selEl=this.$('#card-selected'),candEl=this.$('#card-candidates');
  if(countEl)countEl.textContent=String(draft.ids.length);
  if(selEl){
    selEl.innerHTML=draft.ids.length
      ?draft.ids.map(id=>{
        const it=draft.items.get(id);
        return `<span class="pick-chip">${h(prose(it?.claim||id,36))} <button type="button" class="ghost slim" data-act="cardUnpick" data-json="${h(JSON.stringify({id}))}" aria-label="移除">✕</button></span>`;
      }).join('')
      :'<small class="muted">尚未选择记忆（至少选 1 条，最多 12 条本空间有效本地记忆）。</small>';
  }
  if(candEl){
    const list=draft.candidates||[];
    candEl.innerHTML=list.length
      ?list.slice(0,24).map(x=>{
        const picked=draft.ids.includes(x.id);
        return `<button type="button" class="pick-row${picked?' picked':''}" data-act="${picked?'cardUnpick':'cardPick'}" data-json="${h(JSON.stringify({id:x.id,claim:x.claim,kind:x.kind,version:x.version}))}"><span>${badge(kinds[x.kind]||x.kind)} <b>${h(prose(x.claim,64))}</b></span><small>v${x.version} · ${picked?'✓ 已选':'＋ 选入'}</small></button>`;
      }).join('')
      :'<small class="muted">当前空间没有匹配的可提炼本地记忆（需先在记忆库保存有效经历、事实、偏好、知识、经验或推断之外的记录）。</small>';
  }
};
Desk.prototype.syncCardSubmitState=function(){
  const chk=this.$('#card-approve-check'),btnEl=this.$('#card-submit-btn');
  const prev=this.cardDraft?.preview||null;
  if(chk&&prev&&prev.allowed===false){chk.checked=false;chk.disabled=true}
  else if(chk){chk.disabled=false}
  const approved=!!chk?.checked;
  if(btnEl){
    btnEl.textContent=approved?'核准并生效主题卡':'存为待核草稿';
    btnEl.disabled=approved&&!!prev&&prev.allowed===false;
  }
};
Desk.prototype.refreshCardPreview=async function(){
  const draft=this.cardDraft||(this.cardDraft={ids:[],items:new Map(),candidates:[]});
  const ids=draft.ids.slice();
  const topicInput=this.$('#add-card input[name="topic"]');
  const topic=String(topicInput?.value||'').trim();
  const box=this.$('#card-preview-box');
  const chk=this.$('#card-approve-check');
  if(chk)chk.checked=false;
  const seq=(this._cardPreviewSeq=(this._cardPreviewSeq||0)+1);
  if(!ids.length){
    draft.preview=null;
    if(box)box.innerHTML=renderCardPreviewHtml(null,{count:0});
    this.syncCardSubmitState();
    return null;
  }
  if(box)box.innerHTML=renderCardPreviewHtml(null,{loading:true,count:ids.length});
  const {rev,library,space}=this;
  try{
    const preview=await this.req('card-preview',{ids,topic:topic||undefined,replace:draft.replace});
    if(seq!==this._cardPreviewSeq||this.rev!==rev||this.library!==library||this.space!==space)return null;
    draft.preview={...preview,_ids:ids,_topic:topic};
    if(box)box.innerHTML=renderCardPreviewHtml(preview,{count:ids.length});
    this.syncCardSubmitState();
    return preview;
  }catch(e){
    if(e?.name==='AbortError')return null;
    if(e?.authExpired)throw e;
    if(seq!==this._cardPreviewSeq||this.rev!==rev||this.library!==library||this.space!==space)return null;
    draft.preview=null;
    if(box)box.innerHTML=renderCardPreviewHtml(null,{error:e.message,count:ids.length});
    this.syncCardSubmitState();
    return null;
  }
};
Desk.prototype.syncInboxBatchBar=function(){
  const bar=this.$('#inbox-batch-bar');if(!bar)return;
  const cnt=this.inboxSel.size;
  const numEl=bar.querySelector?.('#inbox-sel-count');
  if(numEl)numEl.textContent=String(cnt);
};
Desk.prototype.buildReviewModalHtml=function(items){
  const libName=this.catalog?.entries?.find(e=>e.id===this.library)?.name||this.library;
  const inbox=this._inboxData&&this._inboxData.library===this.library&&this._inboxData.space===this.space?this._inboxData.data:null;
  const allKnown=[...(inbox?.memories||[]),...(inbox?.cards||[])];
  const quota=inbox?.quota||null;
  const rowsHtml=items.map(it=>{
    const found=allKnown.find(x=>x.id===it.id&&x.version===it.version)||(this.currentDetail?.x?.id===it.id&&this.currentDetail.x.version===it.version?this.currentDetail.x:null);
    const title=found?.claim||it.id;
    const beforeSt=found?.reviewState?(REVIEW_STATE_LABELS[found.reviewState]||found.reviewState):(STATUS_TEXT[found?.status]||'待核');
    const afterSt=it.action==='ratify'?'主人已追认（绑定当前版本）':it.action==='approve-card'?'主题卡已核准生效':'已核准生效（正文不变）';
    return `<div class="item">
      <div class="row"><b>${h(prose(title,80))}</b>${badge(REVIEW_ACTION_LABELS[it.action]||it.action)}</div>
      <small>对象 ${h(String(it.id).slice(0,12))} · v${it.version} · 状态：${h(beforeSt)} → <b>${h(afterSt)}</b></small>
      ${found?.body?`<div class="body">${h(redact(found.body))}</div>`:''}
    </div>`;
  }).join('');
  return `<div class="scope"><p><b>目标环境：${h(libName)} / ${h(this.info?.name||this.space)}</b>${this.info?.db?'<br><small>路径：'+h(this.info.db)+'</small>':''}${this.info?.env?.label?'<br><small class="warn-txt">'+h(this.info.env.label)+'</small>':''}</p></div>${renderQuotaBarHtml(quota)}<div class="stack">${rowsHtml}</div>`;
};
Desk.prototype.runReviewBatch=async function(items){
  if(!this.edit)throw Error('当前为只读模式，无法执行审核操作');
  if(!Array.isArray(items)||!items.length)throw Error('请先显式勾选至少 1 条记录');
  const {library,space}=this;
  this.notice('正在提交核准…');
  const res=await this.req('review-batch',{items});
  if(library!==this.library||space!==this.space)return;
  this._inboxData=null;
  const results=Array.isArray(res?.results)?res.results:[];
  this._inboxResult={library,space,results};
  for(const r of results){
    if(r.ok){
      for(const k of [...this.inboxSel])if(k.startsWith(r.id+'|'))this.inboxSel.delete(k);
    }
  }
  const okCount=results.filter(r=>r.ok).length;
  const failCount=results.length-okCount;
  this.banner={tone:failCount?'warn':'ok',library,space,
    title:`核准处理完成：通过 ${okCount} 条${failCount?' · 未通过 '+failCount+' 条':''}`,
    body:results.map(r=>`• ${String(r.id).slice(0,12)}${r.version!=null?' v'+r.version:''}：${r.ok?'已生效':'未通过'}${r.reason?'（'+r.reason+'）':''}`).join('\n')||'服务端已完成处理。'};
  await this.refresh();
  this.notice(failCount?`已完成 ${okCount} 条，${failCount} 条未通过`:`已核准生效 ${okCount} 条`,failCount>0);
  return res;
};
Desk.prototype.loadCardCandidates=async function(q=''){
  const {rev,library,space}=this;
  const candEl=this.$('#card-candidates');
  if(candEl&&!this.cardDraft?.candidates?.length)candEl.innerHTML='<small class="muted">正在加载本空间可提炼记忆…</small>';
  const list=await this.req('lookup',{q:String(q||''),distill:true});
  if(this.rev!==rev||this.library!==library||this.space!==space)return;
  const draft=this.cardDraft||(this.cardDraft={ids:[],items:new Map(),candidates:[]});
  draft.candidates=list;
  for(const x of list)if(!draft.items.has(x.id))draft.items.set(x.id,x);
  this.renderCardPicker();
};
Desk.prototype.action=async function(act,a,button){
  switch(act){
    case 'addWindow':{
      const list=this.$('.window-list');
      if(list.children.length>=8)throw Error('最多添加 8 个时段');
      list.insertAdjacentHTML('beforeend',outreachWindow(['','']));
      this.updateOutreach(button.form);
      list.lastElementChild.querySelector('input').focus();return;
    }
    case 'removeWindow':{
      const form=button.form;
      button.closest('.outreach-window').remove();this.updateOutreach(form);return this.savePreferences(form);
    }
    case 'muteOutreach':{
      const f=this.$('form[data-op="outreach"]');await f?.saving;
      if(!f?.isConnected)return;
      await this.req('outreach',{...this.info.outreach,enabled:false});
      await this.refresh();this.notice('主动发话已关闭');return;
    }
    case 'toggleFollow':{
      this.followSession=!this.followSession;
      this.unboundHostSession=null;
      const pending=this.pendingAutoSwitch;
      this.pendingAutoSwitch=null;
      if(this.followSession){
        this.notice('已开启实时跟随当前对话');
        await this.pollActiveSession(true);
        const dest=this.boundTarget||pending;
        if(!this.unboundHostSession&&dest&&(dest.library!==this.library||dest.space!==this.space)){
          return this.switchContext(dest.library,dest.space,{follow:true,sessionId:dest.sessionId});
        }
      }else{
        this.boundSessionId=null;this.boundTarget=null;
        this.notice('已切换为手动浏览（不再自动跟随对话切换库）');
      }
      return this.refresh();
    }
    case 'applyPendingFollow':{
      const target=this.pendingAutoSwitch||this.boundTarget;
      this.pendingAutoSwitch=null;
      if(target)return this.switchContext(target.library,target.space,{follow:true,sessionId:target.sessionId});
      return;
    }
    case 'discoverCards':{
      const {created}=await this.req('card-discover');
      await this.refresh();
      this.notice(created?'已生成 '+created+' 张待核主题卡':'没有新的可提炼记忆');
      return;
    }
    case 'renameCards':case 'dismissCards':{
      const snap=this._inboxData;
      if(!this.edit||snap?.library!==this.library||snap.space!==this.space)throw Error('请刷新收件箱');
      const cards=snap.data.cards.filter(x=>a.id?x.id===a.id&&x.version===a.version:this.inboxSel.has(x.id+'|'+x.version+'|approve-card'));
      if(!cards.length)throw Error('请勾选要驳回的主题卡');
      if(act==='renameCards'){
        if(cards.some(x=>x.status!=='pending'))throw Error('需重审的卡片请单独修改标题和依据');
        this.openModal({title:'批量修改标题',confirmLabel:'保存为待核草稿',
          bodyHtml:'<p>正文和依据保持不变，改名后旧卡归档。同名冲突时本批不保存。</p>'+cards.map((x,i)=>'<label>'+h(prose(x.claim,80))+'<input id="card-name-'+i+'" value="'+h(x.claim)+'" maxlength="80"></label>').join(''),
          onConfirm:async()=>{
            const items=cards.map(({id,version},i)=>({id,version,title:this.$('#card-name-'+i).value}));
            const result=await this.req('card-rename',{items});
            this._inboxResult=null;
            await this.refresh();
            this.notice('已修改 '+result.changed+' 张草稿的标题');
          }});
        return;
      }
      this.openModal({title:'驳回 '+cards.length+' 张主题卡',confirmLabel:'确认驳回',
        bodyHtml:'<p>所选卡片将归档，原记忆保留。后台不会再用同一条依据重复提案。</p>'+cards.map(x=>'<b>'+h(prose(x.claim,80))+'</b>').join(''),
        onConfirm:async()=>{
          await this.req('card-dismiss',{items:cards.map(({id,version})=>({id,version}))});
          this._inboxResult=null;
          await this.refresh();
          this.notice('已驳回 '+cards.length+' 张主题卡');
        }});
      return;
    }
    case 'editDraft':{
      const snap=this._inboxData;
      if(!this.edit||snap?.library!==this.library||snap.space!==this.space)throw Error('请刷新收件箱');
      const x=snap.data.cards.find(c=>c.id===a.id&&c.version===a.version);
      if(!x)throw Error('草稿已变化，请刷新');
      this.page='brain';this.filter={};this.cardDraft=null;
      await this.refresh();
      if(this.library!==snap.library||this.space!==snap.space||this.page!=='brain')return;
      const title=this.$('#add-card input[name="topic"]');
      if(!title)return;
      title.value=x.claim;
      this.cardDraft={ids:x.evidence.map(r=>r.id),items:new Map(),candidates:[],preview:null,replace:a};
      title.closest('label').insertAdjacentHTML('beforebegin','<b>修改待核卡 · 改名后旧卡归档，正文随所选依据更新</b>');
      return this.action('addCard',{});
    }
    case 'addCard':{
      const panel=this.$('#add-card');if(!panel)return;
      const goalPanel=this.$('#add');if(goalPanel&&!goalPanel.hidden){goalPanel.hidden=true;goalPanel.open=false}
      if(!panel.hidden&&this.cardDraft?.replace){this.cardDraft=null;return this.refresh()}
      panel.hidden=!panel.hidden;panel.open=!panel.hidden;
      if(!panel.hidden){
        if(!this.cardDraft)this.cardDraft={ids:[],items:new Map(),candidates:[],preview:null};
        this.renderCardPicker();
        await this.loadCardCandidates(this.$('#card-picker-q')?.value||'');
        await this.refreshCardPreview();
        panel.scrollIntoView?.({behavior:'smooth',block:'nearest'});
      }
      return;
    }
    case 'cardPick':{
      const draft=this.cardDraft||(this.cardDraft={ids:[],items:new Map(),candidates:[],preview:null});
      if(!a?.id||draft.ids.includes(a.id))return;
      if(draft.ids.length>=12){this.notice('单张主题卡最多选择 12 条依据',true);return}
      draft.ids.push(a.id);
      if(a.claim)draft.items.set(a.id,a);
      this.renderCardPicker();
      await this.refreshCardPreview();return;
    }
    case 'cardUnpick':{
      if(!this.cardDraft||!a?.id)return;
      this.cardDraft.ids=this.cardDraft.ids.filter(id=>id!==a.id);
      this.renderCardPicker();
      await this.refreshCardPreview();return;
    }
    case 'cardClear':{
      if(this.cardDraft){this.cardDraft.ids=[];this.cardDraft.preview=null}
      this.renderCardPicker();
      await this.refreshCardPreview();return;
    }
    case 'cardRefreshPreview':{
      await this.refreshCardPreview();return;
    }
    case 'evidenceCandidate':{
      if(!this.edit)throw Error('当前为只读模式');
      const cur=this.currentDetail;
      const id=a?.id||cur?.x?.id,version=a?.version??cur?.x?.version;
      if(!id||!version)return;
      const {library,space}=this;
      const ev=await this.req('evidence-preview',{id,version});
      const libName=this.catalog?.entries?.find(e=>e.id===this.library)?.name||this.library;
      const kindOpts=[['fact','事实'],['preference','偏好'],['lesson','经验教训'],['experience','亲身经历'],['hypothesis','待验证假设']];
      const bodyHtml=`<div class="scope"><p><b>将提交到：${h(libName)} / ${h(this.info?.name||this.space)}</b>${this.info?.env?.label?' · <span class="warn-txt">'+h(this.info.env.label)+'</span>':''}</p></div>`+
        (ev.onlyRaw?`<div class="feedback-card warn" data-testid="evidence-only-raw"><b>只有相关原文</b><p>${h(ev.note)}</p></div>`:`<p>${h(ev.note)}</p>`)+
        `<div class="stack"><small><b>证据</b>：${h(ev.title)} · ${h(kinds[ev.kind]||ev.kind)} · v${ev.version}${ev.locator?' · 位置 '+h(ev.locator):''}</small>`+
        `<blockquote class="evidence-quote">${h(ev.quote)}</blockquote>`+
        `<small>上下文：${h(prose(ev.context,300))}</small>`+
        `<small>时态：${h(ev.tenseLabel)} · 说话人：${h(ev.speaker?.label||'未标注说话人')}${ev.speaker?.known?'':'（未记录，不会替你推断）'}</small></div>`+
        `<label>候选类型<select id="ev-kind">${kindOpts.map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label>`+
        `<label>候选主张<input id="ev-claim" type="text" maxlength="240" value="${h(ev.suggested.claim)}"></label>`+
        `<label>候选正文（保留原句与必要上下文）<textarea id="ev-body" rows="6">${h(ev.suggested.body)}</textarea></label>`+
        `<small>仅保存为待核候选，不会自动生效；之后由你在「待你过目」显式确认。</small>`;
      this.openModal({title:'从证据提炼待核候选',confirmLabel:'保存为待核候选',bodyHtml,onConfirm:async()=>{
        const claim=String(this.$('#ev-claim')?.value||'').trim(),body=String(this.$('#ev-body')?.value||'').trim();
        const kindValue=this.$('#ev-kind')?.value||'fact';
        const kind=kindOpts.some(([k])=>k===kindValue)?kindValue:'fact';
        if(!claim||!body)throw Error('请填写候选主张与正文');
        await this.req('evidence-candidate',{id,version:ev.version,claim,body,kind});
        if(this.library!==library||this.space!==space)return;
        this._inboxData=this._inboxResult=null;await this.refresh();
        this.notice('已保存为待核候选，请到「待你过目」核对');
      }});
      return;
    }
    case 'openInbox':{
      this.page='reflection';this.evoTab='inbox';
      if(this.inboxTab!==a?.tab)this.inboxSel.clear();
      this.inboxTab=['memories','cards','plans','suggestions','traces'].includes(a?.tab)?a.tab:'memories';
      return this.refresh();
    }
    case 'inboxTab':{
      if(this.inboxTab!==a)this.inboxSel.clear();
      this.inboxTab=['memories','cards','plans','suggestions','traces'].includes(a)?a:'memories';
      return this.refresh();
    }
    case 'inboxClearSel':{
      this.inboxSel.clear();
      this.el.querySelectorAll('.inbox-chk').forEach(el=>{el.checked=false});
      this.syncInboxBatchBar();return;
    }
    case 'dismissInboxResult':{
      this._inboxResult=null;
      this.$('[data-testid="inbox-batch-result"]')?.remove?.();return;
    }
    case 'inboxUndo':{
      if(!this.edit)throw Error('当前为只读模式');
      const prev=await this.req('review-undo-preview',{id:a.id,version:a.version});
      const {library,space}=this;
      const keep=prev.mode==='keep-changes';
      const downstream=Array.isArray(prev.downstream)?prev.downstream:[];
      const downHtml=downstream.length
        ?`<div class="stack"><b>下游影响（${downstream.length}）</b>${downstream.map(c=>`<div class="item"><div class="row"><b>${h(prose(c.claim,80))}</b>${badge(c.current?'当前有效':'当前已失效',!c.current)}</div><small>${h(c.kind)} · v${c.version} · ${h(c.status)}</small><p class="muted">${h(c.impact)}</p></div>`).join('')}</div>`
        :'<p class="muted">下游影响：未发现仍引用此记录的主题卡。</p>';
      const diffHtml=renderTextDiffHtml(prev.diff?.before?.body||'',prev.diff?.after?.body||'');
      const bodyHtml=keep
        ?`<p><b>${h(this.info.name)} · ${h(prev.diff.after.claim)} v${prev.diff.before.version}→v${prev.diff.after.version}</b></p><div class="probe-verdict warn"><b>审核后有后续修改，不能覆盖新版本</b><p>${h(prev.note)}</p></div><div class="stack"><b>后续修改差异（审核前 → 当前）</b>${diffHtml}</div>${downHtml}`
        :`<p>${h(this.info.name)} · ${h(a.id)} v${h(a.version)} 将恢复审核前的状态。依赖此版本的主题卡将停止参考，历史记录保留。</p>${prev.diff?.changed?`<div class="stack"><b>与审核前差异</b>${diffHtml}</div>`:''}${downHtml}`;
      this.openModal({title:'撤销本次核准',confirmLabel:keep?'确认仅撤销核准（保留修改）':'确认撤销',bodyHtml,
        ...(keep?{requireCheckLabel:'我已核对后续修改差异，确认仅撤销核准标记并保留当前版本，不覆盖后续修改'}:{}),
        onConfirm:async()=>{
          await this.req('review-undo',{id:a.id,version:prev.version,...(keep?{keepChanges:true}:{})});
          if(this.library!==library||this.space!==space)return;
          this._inboxData=this._inboxResult=null;
          await this.refresh();this.notice(keep?'已撤销核准并保留后续修改':'已撤销核准');
        }});
      return;
    }
    case 'inboxSingle':{
      if(!this.edit)throw Error('当前为只读模式');
      if(!a?.id||!['confirm','ratify','approve-card'].includes(a.action))throw Error('不支持的审核操作');
      const item={id:String(a.id),version:Number(a.version),action:a.action};
      const label=REVIEW_ACTION_LABELS[item.action]||'核准';
      const bodyHtml=this.buildReviewModalHtml([item]);
      this.openModal({
        title:`确认执行：${label}`,
        bodyHtml,
        confirmLabel:`确认${label}`,
        requireCheckLabel:'我已核对改前/改后状态、正文与依据，明确由本人点选确认（模型不代签）',
        onConfirm:()=>this.runReviewBatch([item])
      });
      return;
    }
    case 'inboxBatch':{
      if(!this.edit)throw Error('当前为只读模式');
      const items=[...this.inboxSel].map(k=>{
        const [id,ver,action]=k.split('|');
        return {id,version:Number(ver),action};
      }).filter(x=>x.id&&Number.isSafeInteger(x.version)&&['confirm','ratify','approve-card'].includes(x.action));
      if(!items.length){this.notice('请先显式勾选至少 1 条允许处理的记录',true);return}
      if(this._inboxData?.data.cards?.some(x=>x.allowed===false&&items.some(it=>it.id===x.id)))throw Error('所选卡片含失效依据，请先修改或取消勾选');
      const bodyHtml=this.buildReviewModalHtml(items);
      this.openModal({
        title:`批量核准确认（共 ${items.length} 条）`,
        bodyHtml,
        confirmLabel:`确认批量核准 ${items.length} 条`,
        requireCheckLabel:`我已逐条核对以上 ${items.length} 条变更与依据，明确由本人点选确认（模型不代签）`,
        onConfirm:()=>this.runReviewBatch(items)
      });
      return;
    }
    case 'inboxDelegate':{
      if(!this.edit)throw Error('当前为只读模式');
      const targets=[...this.inboxSel].map(k=>{
        const [id,ver,action]=k.split('|');
        return {id,version:Number(ver),action};
      }).filter(x=>x.id&&Number.isSafeInteger(x.version)&&['confirm','ratify','approve-card'].includes(x.action));
      if(!targets.length){this.notice('请先显式勾选至少 1 条允许处理的记录',true);return}
      const libName=this.catalog?.entries?.find(e=>e.id===this.library)?.name||this.library;
      const inbox=this._inboxData&&this._inboxData.library===this.library&&this._inboxData.space===this.space?this._inboxData.data:null;
      const known=new Map([...(inbox?.memories||[]),...(inbox?.cards||[])].map(x=>[x.id,x]));
      const listHtml=targets.map(t=>`<li>${h(prose(known.get(t.id)?.claim||t.id,80))} · v${t.version} · ${h(REVIEW_ACTION_LABELS[t.action]||t.action)}</li>`).join('');
      const bodyHtml=`<div class="scope"><p><b>目标环境：${h(libName)} / ${h(this.info?.name||this.space)}</b>${this.info?.db?'<br><small>路径：'+h(this.info.db)+'</small>':''}${this.info?.env?.label?'<br><small class="warn-txt">'+h(this.info.env.label)+'</small>':''}</p></div><p>将以下对象版本与动作、限时限次委托给当前绑定会话的模型工具（hui_review）。模型仍不能改正文、核准人格、签发授权或跨库。</p><ul>${listHtml}</ul><label>最多成功执行次数 <input id="delegate-count" type="number" min="1" max="${targets.length}" value="${targets.length}"></label><label>有效期 <select id="delegate-ttl"><option value="900">15 分钟</option><option value="3600" selected>1 小时</option><option value="28800">8 小时</option><option value="86400">24 小时</option></select></label>`;
      this.openModal({
        title:`签发受控代办（${targets.length} 项）`,
        bodyHtml,confirmLabel:'确认签发',
        requireCheckLabel:`我已核对以上 ${targets.length} 个对象的版本、动作、次数与期限，明确签发给当前对话的模型工具`,
        onConfirm:async()=>{
          const count=Number(this.$('#delegate-count')?.value),ttlSeconds=Number(this.$('#delegate-ttl')?.value);
          const g=await this.req('review-grant',{targets,count,ttlSeconds});
          this._inboxData=null;this.inboxSel.clear();
          await this.refresh();this.notice('已签发受控代办：剩余 '+g.remaining+' 次');
        }});
      return;
    }
    case 'inboxRevokeGrant':{
      if(!this.edit)throw Error('当前为只读模式');
      this.openModal({title:'撤销受控代办',confirmLabel:'确认撤销',
        bodyHtml:`<p>将立即撤销委托 ${h(String(a.id).slice(0,12))}。当前会话的模型工具之后不能再凭此委托执行任何审核写入；已执行的审核仍可按普通撤销流程处理。</p>`,
        onConfirm:async()=>{
          await this.req('review-grant-revoke',{id:a.id});
          this._inboxData=null;await this.refresh();this.notice('已撤销受控代办');
        }});
      return;
    }
    case 'modalCancel':{this.closeModal();return}
    case 'modalConfirm':{
      const modal=this._modal;
      if(!modal)return;
      if(modal.requireCheck){
        const chk=this.$('#hui-modal-check');
        if(!chk?.checked){this.notice('请先勾选明确确认框后再执行',true);return}
      }
      const fn=modal.onConfirm;
      if(typeof fn==='function')await fn();
      this.closeModal();
      return;
    }
    case 'manual':return this.saveManual(a);
    case 'preset':{
      const p=(await this.req('services')).find(x=>x.id===a.service&&x.models.includes(a.model));
      if(!p)throw Error('服务授权已变化');
      this.servicePreset={name:p.label,provider:p.id,model:a.model,roles:p.roles,kind:'api'};
      try{await this.refresh()}finally{this.servicePreset=null}
      const editor=[...this.el.querySelectorAll('details')].find(v=>v.querySelector('summary')?.textContent==='添加模型');
      if(editor){editor.open=true;editor.scrollIntoView({block:'center'})}
      return;
    }
    case 'diary-history':this.filter={...this.filter,revDay:a.day,revPage:a.page};return this.refresh();
    case 'diary-page':this.filter.page=a.page;return this.refresh();
    case 'diary-source':{
      const v=await this.req('diary',{day:a.day});
      const event=v.days[0]?.events?.find(x=>x.id===a.id&&x.version===a.version);
      if(!event)return this.refresh();
      const buttons=this.el.querySelectorAll('[data-act="diary-source"]');
      const button=[...buttons].find(el=>JSON.parse(el.dataset.json).id===a.id);
      if(button)button.nextElementSibling.textContent=redact(event.body);
      return;
    }
    case 'fold':{
      this.showNav(!this.navOpen);
      if(this.wideNav)persist('hui.fold',!this.navOpen);
      return;
    }
    case 'theme':{this.theme=normalizeTheme(this.theme)==='simple'?'starfield':'simple';persist('hui.theme',this.theme);this.applyTheme();if(this.page==='brain')this.startBrainCanvas?.();if(this.scene){this.scene.reducedMotion=this.theme==='simple'||!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;this.scene.auto=!!this.atlasSpin&&!this.scene.reducedMotion}return}
    case 'brainMode':{
      this.brainMode=a==='synapse'?'synapse':'strata';
      persist('hui.brainMode',this.brainMode);
      this.el.querySelectorAll('[data-act="brainMode"]').forEach(b=>b.classList.toggle('active',JSON.parse(b.dataset.json)===this.brainMode));
      this.startBrainCanvas?.();return;
    }
    case 'atlasMode':{
      this.atlasMode=a==='orrery'?'orrery':'galaxy';
      persist('hui.atlasMode',this.atlasMode);delete this.map.flat;
      return this.refresh();
    }
    case 'atlasLayer':{
      const def=ATLAS_LAYERS.find(l=>l.key===a?.key);
      if(!def)return;
      const cur=this.atlasLayers?.[def.key];
      const on=cur===undefined?!!def.def:!!cur;
      this.atlasLayers={...(this.atlasLayers||{}),[def.key]:!on};
      persist(this.layerKey,this.atlasLayers);this.legendOpen=true;
      delete this.map.flat;
      return this.refresh();
    }
    case 'lenses':{
      this.lensesOpen=!this.lensesOpen;
      this.$('#map-tools').hidden=!this.lensesOpen;
      this.$('.atlas-modebar [data-act="lenses"]').setAttribute('aria-expanded',String(this.lensesOpen));
      return;
    }
    case 'atlasSpin':{
      this.atlasSpin=!this.atlasSpin;persist('hui.spin',this.atlasSpin);
      if(this.scene)this.scene.auto=this.atlasSpin&&normalizeTheme(this.theme)!=='simple';
      const b=this.$('#btn-atlas-spin');
      if(b){b.classList.toggle('active',this.atlasSpin);b.textContent=this.atlasSpin?'⏸ 暂停自转':'▶ 开启自转';}
      return;
    }
    case 'evoTab':{this.memDetailOpen=false;this.evoTab=['inbox','discover','trials','replay'].includes(a)?a:'discover';this.page='reflection';return this.refresh()}
    case 'settingsTab':{this.settingsTab=['semantic','spaces','models','outreach'].includes(a)?a:'semantic';this.page='resources';return this.refresh()}
    case 'closeMemDetail':{
      this.$('[data-record].sel')?.focus?.({preventScroll:true});
      this.serial=(this.serial||0)+1;this.memDetailOpen=false;this.selectedId=null;this.currentDetail=null;
      this.$('.split')?.classList?.add('list-only');
      this.el.querySelectorAll('[data-record]').forEach(el=>el.classList.remove('sel'));
      return;
    }
    case 'jumpToAtlas':{
      this.page='atlas';this.map={...this.map,focus:a.id,detail:true};
      return this.refresh();
    }
    case 'closePulse':{this.pulseTrace=null;this.renderPulseHud();return}
    case 'closeDetail':this.map.detail=false;if(this.$('#detail'))this.$('#detail').hidden=true;this.$('#pulse-hud')?.classList?.remove('shifted');return;
    case 'physical':return this.maintain(a.action,a);
    case 'newChat':await this.req('start-session');return this.notice('已绑定当前库，请从 DSH 会话列表打开');
    case 'dismissBanner':this.banner=null;this.$('.feedback-card')?.remove();return;
    case 'clearFilter':this.filter={};this.memState=null;this._returnFromTrouble=null;break;
    case 'fillExample':{
      const f=this.$('form[data-op="remember"]');if(!f)return;
      f.elements.kind.value='preference';f.elements.claim.value='周报格式';f.elements.body.value='先给结论，再列风险';
      f.elements.claim.focus();this.notice('已填入示例，确认无误后点击「保存记忆」');return;
    }
    case 'fillGoalExample':{
      const f=this.$('form[data-op="goal"]');if(!f)return;
      f.elements.text.value='每周五汇总周报，跟踪交付风险';
      f.elements.text.focus();this.notice('已填入示例，确认无误后点击「保存目标」');return;
    }
    case 'fillDocExample':{
      const f=this.$('form[data-op="docs"]');if(!f)return;
      this._docUpdateLock=null;this._docUpdateSourceId=null;
      f.elements.source.readOnly=false;f.elements.version.readOnly=false;
      f.elements.source.value='weekly.md';
      f.elements.title.value='周报约定';
      f.elements.version.value='';
      f.elements.body.value='# 交付\n周报截止日是周五。\n提交方式是邮件。';
      const noteEl=this.$('#doc-update-note');if(noteEl){noteEl.hidden=true;noteEl.innerHTML=''}
      f.elements.body.focus();this.notice('已填入示例资料，核对无误后点击「核对并导入」');return;
    }
    case 'cancelDocUpdate':{
      this._docUpdateLock=null;this._docUpdateSourceId=null;
      const f=this.$('form[data-op="docs"]');
      if(f){
        f.elements.source.readOnly=false;f.elements.version.readOnly=false;
        f.elements.version.value='';
        const errEl=f.querySelector?.('.form-error');if(errEl){errEl.hidden=true;errEl.innerHTML=''}
      }
      const noteEl=this.$('#doc-update-note');if(noteEl){noteEl.hidden=true;noteEl.innerHTML=''}
      this.notice('已退出同来源更新模式，可重新选择或输入目标资料');return;
    }
    case 'prefillDocUpdate':{
      const det=this.currentDetail?.x?.id===a?.id?this.currentDetail.x:(await this.req('detail',{id:a.id})).x;
      if(!det||det.kind!=='document'||det.zone!=='external')return;
      const hasSecretSource=hasSecret(det.source),hasSecretTitle=hasSecret(det.claim),hasSecretBody=hasSecret(det.body);
      const pf={
        id:det.id,
        source:hasSecretSource?'':det.source,
        _rawSource:det.source,
        sourceDisplay:prose(det.source,60),
        title:hasSecretTitle?'':det.claim,
        version:det.version,
        body:hasSecretBody?'':det.body,
        hasSecretSource,hasSecretTitle,hasSecretBody
      };
      if(this.page!=='docs'){
        this._pendingDocPrefill=pf;this.page='docs';this.filter={};return this.refresh();
      }
      this.applyDocPrefill(pf);return;
    }
    case 'atlasPick':{
      if(!a?.id)return;
      this.map.focus=a.id;this.map.detail=true;
      this.scene?.setFocus?.(a.id);
      this.traceTrail=[];this.traceCtx=null;
      return this.inspect(a.id,true);
    }
    case 'traceTo':{
      if(!a?.id)return;
      const cur=this.currentDetail;
      if(cur&&cur.library===this.library&&cur.space===this.space&&cur.x?.id){
        const snap={
          library:this.library,space:this.space,page:this.page,
          filter:{...this.filter},
          map:this.page==='atlas'?{...this.map,view:this.scene?.getView?.()}:{},
          selectedId:cur.x.id,label:safeQuery(cur.x),kind:cur.x.kind,
          refVersion:this.traceCtx?.targetId===cur.x.id?this.traceCtx.refVersion:undefined,
          locator:this.traceCtx?.targetId===cur.x.id?this.traceCtx.locator:undefined
        };
        this.traceTrail=[...(this.traceTrail||[]).filter(t=>t.library===this.library&&t.space===this.space).slice(-11),snap];
      }
      this.traceCtx={targetId:a.id,refVersion:a.refVersion,locator:a.locator||''};
      if(this.page==='atlas')this.map.detail=true;
      return this.inspect(a.id,true);
    }
    case 'traceBack':{
      const same=(this.traceTrail||[]).filter(t=>t.library===this.library&&t.space===this.space);
      const steps=Math.max(1,Math.min(Number(a?.steps)||1,same.length));
      if(!same.length){this.traceTrail=[];this.traceCtx=null;return}
      const dest=same[same.length-steps];
      this.traceTrail=same.slice(0,same.length-steps);
      this.traceCtx=dest.refVersion?{targetId:dest.selectedId,refVersion:dest.refVersion,locator:dest.locator||''}:null;
      if(dest.page!==this.page){
        this.page=dest.page;this.filter={...dest.filter};
        if(dest.page==='atlas')this.map={...dest.map,focus:dest.selectedId,detail:true};
        this.selectedId=dest.selectedId;this.focusId=dest.selectedId;
        return this.refresh();
      }
      try{
        if(this.page==='atlas'){
          this.map={...this.map,focus:dest.selectedId,detail:true};
          this.scene?.setFocus?.(dest.selectedId);
        }
        await this.inspect(dest.selectedId,true);
        if(this.currentDetail&&!this.currentDetail.current){
          this.notice('原记录已失效或已归档，已在详情中说明原因',true);
        }
      }catch(e){
        if(e?.authExpired)throw e;
        this.traceCtx=null;
        this.notice('原节点已不可用（'+e.message+'），已返回当前可用结果',true);
        const fallback=this.page==='atlas'?this.g?.nodes?.[0]?.id:this.rows?.[0]?.id;
        if(fallback)await this.inspect(fallback,true);
      }
      return;
    }
    case 'inspectPlanTarget':{
      if(!a?.id)return;
      if(a.planId)this.focusPlanId=a.planId;
      this.traceTrail=[];this.traceCtx=null;
      await this.inspect(a.id,true);
      const det=this.$('#detail');
      if(det)det.scrollIntoView?.({behavior:'smooth',block:'nearest'});
      return;
    }
    case 'scrollAttention':{
      const el=this.$('#brain-attention');if(el)el.scrollIntoView({behavior:'smooth',block:'start'});return;
    }
    case 'gotoPrefs':{
      this.page='memory';this.filter={status:'preference'};this.memState=null;break;
    }
    case 'resetAttentionDraft':{
      const f=this.$('form[data-op="attention"]');if(!f||!this.info?.attention)return;
      for(const k of attentionKeys)if(f.elements[k])f.elements[k].checked=!!this.info.attention[k];
      this.syncAttentionForm(f);this.notice('已放弃未保存的参考范围修改');return;
    }
    case 'restoreAttention':{
      const snap=this.lastAttentionChange;
      if(!this.edit||!snap||snap.library!==this.library||snap.space!==this.space){
        this.lastAttentionChange=null;
        this.notice('没有可用于当前库与空间的上一组设置，已重新读取最新状态',true);
        return this.refresh();
      }
      const latest=await this.req('summary');
      if(latest.id!==snap.space||!sameAttention(latest.attention,snap.after)||snap.rev&&latest.rev?.attention!==snap.rev){
        this.lastAttentionChange=null;
        this.banner={tone:'warn',library:this.library,space:this.space,title:'参考范围已被另行修改，未执行覆盖恢复',body:'检测到服务端当前设置与您上次保存的结果不一致。为避免覆盖他人改动，本次未写入，已重新读取最新设置：'+describeAttentionState(latest.attention)+'。'};
        await this.refresh();
        this.notice('设置已被另行修改，已重新读取最新配置',true);
        return;
      }
      return this.change('attention',{...snap.before,_restoring:true,_expectedBase:snap.after,_expectedRev:snap.rev});
    }
    case 'openProbe':{
      const targetId=a?.id;
      if(!targetId)return;
      if(this._returnFromTrouble&&this._returnFromTrouble.targetId!==targetId)this._returnFromTrouble=null;
      const cur=this.currentDetail;
      const sameShown=cur&&cur.library===this.library&&cur.space===this.space&&cur.x?.id===targetId&&this.$('#probe-box')?.dataset.targetId===targetId;
      if(!sameShown){
        try{await this.inspect(targetId,true)}
        catch(e){
          if(e?.authExpired)throw e;
          this.notice('无法定位目标记录：'+e.message+'，请检查当前库、空间或权限。',true);
          return;
        }
      }
      const after=this.currentDetail;
      if(!after||after.x?.id!==targetId)return;
      const box=this.$('#probe-box');
      if(!box||box.dataset.targetId!==targetId){
        const st=STATUS_TEXT[after.x.status]||after.x.status;
        this.notice(`目标记录当前为「${after.x.conflict?'冲突待核':st}」状态，暂不可试查，请先查看详情状态说明。`,true);
        return;
      }
      box.hidden=false;
      const noticeEl=box.querySelector('.probe-notice');
      if(noticeEl){
        if(a.version!=null&&Number(a.version)!==after.x.version){
          noticeEl.innerHTML=`<p class="warn-line">提示：该记录已从 v${h(a.version)} 变更为 v${after.x.version}，当前试查将核对最新版本 v${after.x.version}。</p>`;
          noticeEl.hidden=false;
        }else{noticeEl.hidden=true;noticeEl.innerHTML=''}
      }
      const inp=box.querySelector('input[name="q"]');
      if(inp){inp.value=safeQuery(after.x);inp.focus();inp.select()}
      box.scrollIntoView({behavior:'smooth',block:'nearest'});return;
    }
    case 'openProposal':{
      const box=this.$('#proposal-box');if(!box)return;
      const more=box.closest?.('.more-record');if(more)more.open=true;
      box.open=true;
      const f=box.querySelector('form[data-op="proposal"]');
      if(f&&a?.kind&&[...f.elements.kind.options].some(o=>o.value===a.kind))f.elements.kind.value=a.kind;
      this.syncProposalForm(f);
      box.scrollIntoView({behavior:'smooth',block:'nearest'});
      const area=f?.elements.text;
      if(area&&!area.disabled)area.focus();
      else f?.querySelector('button.primary')?.focus();
      return;
    }
    case 'openTrouble':{
      const snap=this._lastSearchSnap&&this._lastSearchSnap.library===this.library&&this._lastSearchSnap.space===this.space?this._lastSearchSnap:null;
      const fromPage=a?.fromPage||snap?.fromPage||this.page;
      const rawQ=snap?.q||'';
      const qMasked=!!snap?.qMasked||hasSecret(rawQ);
      this._troubleCtx={
        library:this.library,space:this.space,
        kind:a?.kind||'semantic',
        fromPage,
        fromFilter:snap?.fromFilter?{...snap.fromFilter}:{...this.filter},
        fromMap:fromPage==='atlas'?{...this.map}:null,
        q:qMasked?'':rawQ,
        qMasked,
        targetId:snap?.targetId||this.selectedId||null,
        targetVersion:snap?.targetVersion??this.currentDetail?.x?.version??null,
        prevStats:snap?.prevStats||null
      };
      this.page='resources';this.settingsTab='semantic';this.filter={};
      return this.refresh();
    }
    case 'returnToTrouble':{
      const tc=this._troubleCtx;
      this._troubleCtx=null;
      this.banner=null;
      if(!tc||tc.library!==this.library||tc.space!==this.space){
        this._returnFromTrouble=null;
        this.notice('当前库或空间已变化，已清空旧排查上下文',true);
        return this.refresh();
      }
      this._returnFromTrouble={...tc};
      this.page=tc.fromPage||'memory';
      this.filter={...(tc.fromFilter||{})};
      if(this.page==='atlas'&&tc.fromMap)this.map={...tc.fromMap};
      if(this.page!=='recall'&&tc.targetId){this.selectedId=tc.targetId;this.focusId=tc.targetId;}
      return this.refresh();
    }
    case 'openResParams':{
      if(this.page!=='resources'||this.settingsTab!=='semantic'){
        this.page='resources';this.settingsTab='semantic';this.filter={};
        await this.refresh();
      }
      const panel=this.$('#settings');
      if(panel){panel.hidden=false;panel.open=true;panel.scrollIntoView?.({behavior:'smooth',block:'nearest'});}
      return;
    }
    case 'testConnection':{
      const {rev,library,space}=this;
      const box=this.$('#conn-result'),bg=this.$('#conn-badge');
      if(box)box.innerHTML='<p class="muted">正在使用固定测试文本请求本机 BGE-M3（冷载可能需要数秒）…</p>';
      try{
        const res=await this.req('connection');
        if(this.rev!==rev||this.library!==library||this.space!==space)return;
        this._connCheck={ok:true,library,space,at:Math.floor(Date.now()/1000),dimensions:res.dimensions,ms:res.ms,tokens:res.tokens};
        if(box)box.innerHTML=renderConnResult(this._connCheck);
        if(bg){bg.className='badge';bg.textContent='已测：可连接';}
        this.notice(`本机连接成功 · ${res.dimensions} 维 · ${Math.round(res.ms)} ms（未改动开关与原查询）`);
      }catch(e){
        if(e?.name==='AbortError')return;
        if(e?.authExpired)throw e;
        if(this.rev!==rev||this.library!==library||this.space!==space)return;
        this._connCheck={ok:false,library,space,at:Math.floor(Date.now()/1000),error:e.message};
        if(box)box.innerHTML=renderConnResult(this._connCheck);
        if(bg){bg.className='badge warn';bg.textContent='已测：连接失败';}
        this.notice('本机服务连接失败：'+e.message,true);
      }
      return;
    }
    case 'checkReceipts':{
      const out=this.$('#receipt-result');if(!out)return;
      const {rev,library,space}=this;
      out.innerHTML='<p class="muted">正在核对近期注入回执与快照尝试…</p>';
      const {receipts,events}=await this.req('review');
      if(this.rev!==rev||this.library!==library||this.space!==space)return;
      const libName=this.catalog.entries.find(e=>e.id===this.library)?.name||this.library;
      const matched=[];
      for(const r of receipts){
        const hit=(r.result?.shown||[]).find(s=>s.id===a.id);
        if(hit)matched.push({at:r.at,version:hit.version,bytes:r.result.bytes});
      }
      const diagBlock=block('排查：查看本空间近期快照尝试（为什么没看到回执？）',renderDeliveryDiag(events,receipts,this.info,libName,{compact:true}),!matched.length);
      if(matched.length){
        out.innerHTML=`<div class="probe-verdict ok"><b>近期回执中找到 ${matched.length} 次交付记录</b>`+
          matched.slice(0,5).map(m=>`<div class="muted">交付时间 ${date(m.at)} · 当时版本 v${m.version}${Number(a.version)===m.version?'（与当前版本一致）':'（版本已变，当前为 v'+a.version+'）'}</div>`).join('')+
          `<div class="actions">${btn('前往完整回执页','page','recall','slim')}</div></div>`+diagBlock;
      }else{
        out.innerHTML=`<div class="probe-verdict muted-box"><b>近期回执中未找到这条记录</b><p class="muted">仅检查最近 25 条本地非空注入回执，未匹配不代表历史上从未使用；试查检索本身不会产生回执。</p><div class="actions">${btn('前往完整回执页','page','recall','slim')}</div></div>`+diagBlock;
      }
      return;
    }
    case 'memLayer':{
      this.memLayer=['persona','cards','units','docs'].includes(a)?a:'units';
      this.filter={};this.memState=null;this.memDetailOpen=false;this.focusId=null;
      if(this.page!=='memory')this.page='memory';
      break;
    }
    case 'page':{
      if(HIDDEN_PAGES.has(a))a='atlas';
      if(this.page==='memory')this.memState={library:this.library,space:this.space,filter:{...this.filter},scroll:this.$('.surface')?.scrollTop||0};
      if(this.page==='docs'&&a!=='docs'){this._docUpdateLock=null;this._docUpdateSourceId=null;}
      this._returnFromTrouble=null;
      if(a!==this.page)this.memDetailOpen=false;
      if(this.page==='brain'&&this.cardDraft?.replace)this.cardDraft=null;
      if(a==='reflection'&&this.info?.cardPending){this.evoTab='inbox';this.inboxTab='cards';this.inboxSel.clear()}
      this.page=a;
      if(a==='memory'&&this.memState?.library===this.library&&this.memState?.space===this.space)this.filter={...this.memState.filter};
      else{this.filter={};if(a==='memory')this.memDetailOpen=false;}
      break;
    }
    case 'inspect':this.traceTrail=[];this.traceCtx=null;this._returnFromTrouble=null;return this.inspect(a.id);
    case 'add':case 'settings':{
      if(act==='add'){const cardPanel=this.$('#add-card');if(cardPanel&&!cardPanel.hidden){cardPanel.hidden=true;cardPanel.open=false}}
      const panel=this.$('#'+act);panel.hidden=!panel.hidden;panel.open=!panel.hidden;
      if(!panel.hidden)panel.scrollIntoView?.({behavior:'smooth',block:'nearest'});return;
    }
    case 'historyPreview':{
      const {library,space}=this,epoch=this.catalog?.epoch,same=()=>this.library===library&&this.space===space&&this.catalog?.epoch===epoch;
      const plan=await this.req('history-preview');
      if(!same())return;
      if(!plan.total){this.notice('没有尚未处理的历史片段');return}
      if(!confirm(this.library+' / '+this.info.name+' · 历史提炼\n剩余 '+plan.total+' 条，本批检查 '+plan.checked+' 条，其中 '+plan.eligible+' 条可提炼，跳过 '+plan.skipped+' 条。\n仅在本地提取明确关系，保留原句与依据，标记本批已处理。不调用模型。确认继续？')||!same())return;
      const result=await this.req('history-apply',{stamp:plan.stamp});
      if(!same())return;
      await this.refresh();
      this.notice('新增 '+result.created+' 条知识，剩余 '+result.remaining+' 个片段。可在“提炼知识”中核对。');
      return;
    }
    case 'extractAll':{
      if(!confirm('将分段发送该资料原文到当前 DSH 已选模型。继续提交吗？'))return;
      await this.req('extract',a);this.notice('已排队，空闲后处理。可在设置页查看进度。');return;
    }
    case 'loadModels':{
      const x=await this.req('inventory');
      this.$('#sources').innerHTML='<p>本机服务 · '+(x.network==null?'离线':x.network+' ms')+'　已驻留显存 · '+(x.resident.length?x.resident.map(v=>v.vram==null?'未报告':Math.round(v.vram/1048576)+' MiB').join('、'):'无数据')+'</p>'+
        [...x.dsh.map(v=>({...v,kind:'dsh'})),...x.local.map(model=>({kind:'ollama',model,provider:'ollama'})),...x.apis.flatMap(v=>v.models.map(model=>({kind:'api',model,provider:v.id})))].map(v=>btn(v.provider+' / '+v.model,'chooseModel',v)).join('');return;
    }
    case 'chooseModel':{
      const f=[...this.el.querySelectorAll('form[data-op=model]')].at(-1);
      for(const k of ['kind','model','provider'])f.elements[k].value=a[k];
      f.elements.name.value=a.model;f.closest('details').open=true;f.scrollIntoView({block:'center'});return;
    }
    case 'refresh':break;
    case 'legacy':this.legacy=a;break;
    case 'offset':Object.assign(this.filter,a);break;
    case 'topic':this.map={...this.map,...a,offset:0};break;
    case 'region':this.map={...a,q:this.map.q,focus:this.map.focus,limit:this.map.limit};break;
    case 'cross':Object.assign(this.map,{cross:!this.map.cross,offset:0});break;
    case 'group':Object.assign(this.map,a);break;
    case 'mapFrom':case 'mapTo':{
      const field=this.$(act==='mapFrom'?'[name=from]':'[name=to]');
      field.value=this.g.nodes.find(x=>x.id===a.id)?.claim||'已选择';field.dataset.selected=a.id;field.closest('details').open=true;return;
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
Desk.prototype.submit=async function(op,a,f,button){
  switch(op){
    case 'outreach':{
      await f.saving;if(!f.isConnected||f.dataset.scope!==JSON.stringify([this.library,this.space]))return;
      const p=outreachValues(f),enabled=button?.value==='enable',key=f.elements.recipient.value;
      if(!enabled&&!this.info.outreach.legacy)return this.savePreferences(f);
      const follow=key==='auto',list=this.info.destinations||[],dest=follow?list.find(x=>x.recent):list[Number(key)];
      if(p.maxGap<p.gap)throw Error('最长间隔不能小于最短间隔');
      if(!p.days.length||p.mode==='window'&&!p.offPeak&&!p.windows.length||p.windows.some(([a,b])=>a===b)||p.quiet&&p.from===p.to)
        throw Error('请检查重复日期和允许发话的时间范围');
      if(!allowedMinutes(p,false).length)throw Error('允许时段与免打扰完全重叠');
      if(!enabled&&this.info.outreach.enabled)throw Error('请明确选择更新或关闭');
      const ready=()=>dest&&!this.pendingAutoSwitch&&!this.unboundHostSession&&f.isConnected;
      if(enabled){
        if(!ready())throw Error('当前对话已变化，请刷新后确认');
        if(!confirm(`${follow?'自动跟随':'固定到'} ${this.library} / ${this.info.name} 的对话 …${dest.sessionId.slice(-8)}？\n${p.mode==='anytime'?'全天随机（含高峰）':p.offPeak?'仅在低峰随机':'自选时段随机（允许高峰）'}，每天最多 ${p.limit} 次，间隔 ${p.gap}–${p.maxGap} 分钟。${p.topic==='goal'?'会将一条有效本地目标交给模型。':p.topic==='card'?'会将一张已核准的本地主题卡交给模型。':'延续本对话。'}将调用 ${dest.model}，可能产生费用。`))return;
        if(!ready())throw Error('当前对话已变化，请刷新后确认');
      }
      await this.req(op,{...p,enabled,rev:Number(f.dataset.rev),follow,...(enabled?{targetId:dest.sessionId,model:dest.model,provider:dest.provider}:{})});
      await this.refresh();this.notice(enabled?'主动发话计划已启用':'规则已保存，主动发话保持关闭');return;
    }
    case 'manual':return this.saveManual(a,f);
    case 'library-create':case 'library-rename':case 'library-import':
      return this.maintain(op.split('-')[1],a);
    case 'diary-filter':this.filter={day:a.day,topic:a.topic,page:0};return this.refresh();
    case 'diary-config':return this.change(op,{enabled:!!a.enabled,auto:!!a.auto,daily:Number(a.daily)});
    case 'diary-note':return this.change(op,{...a,version:Number(a.version)});
    case 'at':{
      const rows=await this.req('history-at',{q:a.q,known:Math.floor(new Date(a.known).getTime()/1000),valid:Math.floor(new Date(a.valid).getTime()/1000)});
      this.$('#past').innerHTML=rows.map(x=>`<div class="item">${detailButton(x.id,x.claim)}<p>${h(prose(x.text))}</p><small>第 ${x.version} 版 · ${date(x.recorded)} 记录</small></div>`).join('')||empty('该时点没有可见的有效记录');return;
    }
    case 'topic-label':return this.change(op,{...a,version:+a.version,tags:a.tags.split(/[，,]/u).map(x=>x.trim()).filter(Boolean)});
    case 'attention':return this.change(op,{goals:!!a.goals,context:!!a.context,cards:!!a.cards,preferences:!!a.preferences});
    case 'lifecycle':return this.change(op,a);
    case 'outcome':
      if(!['yes','no'].includes(a.success)||!['1','-1'].includes(a.vote))throw Error('请明确选择任务完成情况和评价');
      return this.change(op,{...a,success:a.success==='yes',vote:Number(a.vote)});
    case 'growth-options':return this.change(op,{patch:Object.fromEntries(Object.entries(a).map(([k,v])=>[k,Number(v)]))});
    case 'offer':return this.change(op,{...a,expires:Math.floor(Date.now()/1000)+3600*Number(a.hours)});
    case 'create':return this.change(op,{...a,id:a.id?.trim()||'space-'+crypto.randomUUID()});
    case 'assign':return this.change('model-edit',{entry:{action:'assign',...a}});
    case 'model':{
      const {generate,reflect,extract,...x}=a;
      return this.change('model-edit',{entry:{...x,context:+x.context,version:+x.version||undefined,enabled:x.enabled==='yes',port:+x.port,roles:['generate','reflect','extract'].filter(k=>a[k])}});
    }
    case 'map':this.map={region:this.map.region,topic:this.map.topic,cross:this.map.cross,focus:this.map.focus,...a,limit:Number(a.limit)};return this.refresh();
    case 'path':a.from=await this.chosen(f.elements.from);a.to=await this.chosen(f.elements.to);this.map={...this.map,...a,offset:0};return this.refresh();
    case 'filter':this._returnFromTrouble=null;this.filter=a;return this.refresh();
    case 'config':{
      if(this.page==='resources'&&a.coreBytes!=null){
        const [,min,max]=this.info.groups.resources.coreBytes;
        if(!String(a.coreBytes).trim()||!Number.isInteger(Number(a.coreBytes))||a.coreBytes<min||a.coreBytes>max)throw Error(`独立核心预算应为 ${min}–${max} 的整数字节数`);
      }
      return this.change('config',{global:this.page==='resources',patch:{[this.page]:Object.fromEntries(Object.entries(a).map(([k,v])=>[k,Number(v)]))}},f);
    }
    case 'import':{
      const turn=this.rev;const {resources,...patch}=JSON.parse(await a.file.text());if(turn!==this.rev)return;return this.change('config',{patch});
    }
    case 'provider':return this.change('provider',{...a,port:Number(a.port),action:'save'});
    case 'proposal':{
      if((a.library&&a.library!==this.library)||(a.space&&a.space!==this.space))throw Error('当前库或空间已切换，已取消提交审核方案');
      return this.change(op,{kind:a.kind,target:a.target,version:Number(a.version),text:a.text});
    }
    case 'distill':{
      if((a.library&&a.library!==this.library)||(a.space&&a.space!==this.space))throw Error('当前库或空间已切换，已取消提炼');
      const ids=this.cardDraft?.ids?.slice()||[];
      if(!ids.length||ids.length>12)throw Error('请先点选 1–12 条本空间有效本地记忆');
      const topic=String(a.topic||'').trim();
      if(topic.length>80)throw Error('主题卡标题最多 80 字');
      const approve=a.approve==='on'||a.approve===true||!!f?.elements?.approve?.checked;
      const prev=this.cardDraft?.preview;
      const samePreview=!!(prev&&Array.isArray(prev._ids)&&prev._ids.length===ids.length&&prev._ids.every((v,i)=>v===ids[i])&&String(prev._topic||'')===topic);
      const replace=this.cardDraft?.replace;
      if(replace&&(!samePreview||!prev.stamp))throw Error('请更新预览再保存修改');
      if(approve){
        if(!samePreview||!prev?.stamp){
          await this.refreshCardPreview();
          throw Error('预览与当前选择不一致，已刷新实时预览；请核对完整正文与字节预算后重新勾选确认');
        }
        if(prev.allowed===false)throw Error(prev.reason||'当前主题卡预览未通过校验，请精简或拆分后再核准');
        return this.change('distill',{ids,topic:topic||undefined,stamp:prev.stamp,approve:true,replace});
      }
      const payload={ids,topic:topic||undefined,replace};
      if(samePreview&&prev?.stamp)payload.stamp=prev.stamp;
      return this.change('distill',payload);
    }
    case 'auto':case 'permit':return this.change(op==='auto'?'controls':op,{...a,ids:[await this.chosen(f.elements.ids)],expires:Math.floor(Date.now()/1000)+3600*Number(a.hours)});
    case 'remember':return this.change(op,{input:a});
    case 'docs':{
      const ver=a.version===''||a.version==null?undefined:Number(a.version);
      if(this._docUpdateLock&&(a.source!==this._docUpdateLock.source||ver!==this._docUpdateLock.version)){
        const errEl=f?.querySelector?.('.form-error')||this.$('form[data-op="docs"]')?.querySelector?.('.form-error');
        if(errEl){
          const targetDesc=this._docUpdateLock.maskedSource
            ?`已选定的同来源资料（v${this._docUpdateLock.version}，原来源编号含敏感字段已隐藏）`
            :`来源「${h(prose(this._docUpdateLock.source,60))}」（v${this._docUpdateLock.version}）`;
          errEl.innerHTML=`<div>当前已锁定更新 ${targetDesc}，您输入的来源编号或版本号与原记录不一致，已阻止提交（不会覆盖其他资料）。请核对原来源编号，或先点击「取消更新」再处理其他资料。</div>`;
          errEl.hidden=false;
        }
        this.notice('输入与已锁定的原资料不一致，已拦截，未写入',true);
        return;
      }
      return this.change(op,{files:[{...a,version:ver}]});
    }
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
    case 'probe':{
      const {rev,library,space}=this;
      const out=this.$('#probe-result');if(!out)return;
      if(a.library!==library||a.space!==space){out.innerHTML='<p class="muted">已切换库或空间，已忽略旧请求。</p>';return}
      const probeNotice=this.$('#probe-box')?.querySelector?.('.probe-notice');
      if(probeNotice){probeNotice.hidden=true;probeNotice.innerHTML='';}
      const prevReturn=this._returnFromTrouble&&this._returnFromTrouble.library===library&&this._returnFromTrouble.space===space&&this._returnFromTrouble.fromPage===this.page?this._returnFromTrouble:null;
      out.innerHTML='<p class="muted">正在检索当前空间…</p>';
      const {hits,stats}=await this.req('search',{q:a.q});
      if(this.rev!==rev||this.library!==library||this.space!==space)return;
      this._returnFromTrouble=null;
      const hasSem=v=>Array.isArray(v.reasons)&&v.reasons.includes('语义');
      const idx=hits.findIndex(v=>!v.item.shared&&v.item.id===a.id&&v.item.version===Number(a.version));
      const sameIdDiffVer=idx<0?hits.find(v=>!v.item.shared&&v.item.id===a.id):null;
      const targetSemantic=idx>=0&&hasSem(hits[idx]);
      const anySemantic=hits.some(hasSem);
      const otherSemantic=!targetSemantic&&hits.some((v,i)=>i!==idx&&hasSem(v));
      const qHasSec=hasSecret(a.q);
      this._lastSearchSnap={
        library,space,fromPage:this.page,fromFilter:{...this.filter},
        q:qHasSec?'':a.q,qMasked:qHasSec,
        targetId:a.id,targetVersion:Number(a.version),
        prevStats:{degraded:!!stats.degraded,targetSemanticHit:targetSemantic,anySemanticHit:anySemantic,hitsCount:hits.length,ms:stats.ms}
      };

      // 仅在库、空间、入口、非敏原查询、目标 ID 且版本号完全一致时展示前后对照
      let compareBox='';
      if(prevReturn&&!prevReturn.qMasked&&prevReturn.targetId===a.id&&prevReturn.q===a.q){
        if(Number(prevReturn.targetVersion)===Number(a.version)){
          const pTxt=prevReturn.prevStats?.degraded?'语义未完成（已降级）':prevReturn.prevStats?.targetSemanticHit?'本条靠语义找到':prevReturn.prevStats?.anySemanticHit?'其他结果有语义命中（本条非语义）':'未出现语义命中';
          const nTxt=stats.degraded?'语义仍未完成（已降级）':targetSemantic?'本条已靠语义找到':otherSemantic?'其他结果有语义命中（本条仍靠词面/关系）':'仍未出现语义命中';
          compareBox=`<div class="note"><b>同问题复查对照（前次与本次分开记录）：</b>前次「${pTxt}」（${prevReturn.prevStats?.hitsCount??0} 条）→ 本次「${nTxt}」（${hits.length} 条）。</div>`;
        }else{
          compareBox=`<div class="note"><b>记录版本已变（v${h(prevReturn.targetVersion)} → v${h(a.version)}）：</b>本次按新版本独立展示结果，不与旧版本混比。</div>`;
        }
      }

      // 第一屏先回答：找到没有、用没用上语义、下一步做什么
      let leadCard='';
      if(idx>=0){
        const hit=hits[idx],src=hit.item.source?prose(translate(hit.item.source,hit.item.source),80):'未记录来源';
        if(stats.degraded){
          leadCard=`<div class="probe-verdict warn"><b>按文字找到了这条记录（第 ${idx+1} 位），语义检索这次没能完成</b><p class="muted">保留了词面/时间/关系可用结果；接口未返回具体降级原因（不臆测原因），可去设置逐项核对。</p><div class="actions">${btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:this.page},'slim primary')}${btn('查看注入回执与快照排查','checkReceipts',{id:a.id,version:Number(a.version)},'slim')}</div>${block('查看本次命中细节',`<small>v${hit.item.version} · ${stats.ms.toFixed(0)} ms · 命中理由：${h(hit.reasons.join(' / '))} · 来源：${h(src)}。本次仅试查，不代表已送入对话或被助手采用。</small>`)}</div>`;
        }else if(targetSemantic){
          leadCard=`<div class="probe-verdict ok"><b>已找到这条记录，且本条靠语义命中（第 ${idx+1} 位）</b><p class="muted">本次未报告降级，且本条命中理由包含「语义」${hit.cos>0?'（相似度 '+hit.cos.toFixed(2)+'）':''}。</p><div class="actions">${btn('查看注入回执与快照排查','checkReceipts',{id:a.id,version:Number(a.version)},'slim')}</div>${block('查看本次命中细节',`<small>v${hit.item.version} · ${stats.ms.toFixed(0)} ms · 命中理由：${h(hit.reasons.join(' / '))} · 来源：${h(src)}。本次仅试查，不代表已送入对话或被助手采用。</small>`)}</div>`;
        }else if(otherSemantic){
          leadCard=`<div class="probe-verdict ok"><b>按文字找到了这条记录（第 ${idx+1} 位）；本条未靠语义命中</b><p class="muted">其他返回结果中有语义命中，但本条仅凭词面/时间/关系找到。</p><div class="actions">${btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:this.page},'slim')}${btn('查看注入回执与快照排查','checkReceipts',{id:a.id,version:Number(a.version)},'slim')}</div>${block('查看本次命中细节',`<small>v${hit.item.version} · ${stats.ms.toFixed(0)} ms · 命中理由：${h(hit.reasons.join(' / '))} · 来源：${h(src)}。本次仅试查，不代表已送入对话或被助手采用。</small>`)}</div>`;
        }else{
          leadCard=`<div class="probe-verdict muted-box"><b>按文字找到了这条记录（第 ${idx+1} 位），本次未出现语义命中依据</b><p class="muted">本次未报告降级，但结果中均未出现「语义」命中（可能开关未开或本空间尚无可用向量索引）。</p><div class="actions">${btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:this.page},'slim')}${btn('查看注入回执与快照排查','checkReceipts',{id:a.id,version:Number(a.version)},'slim')}</div>${block('查看本次命中细节',`<small>v${hit.item.version} · ${stats.ms.toFixed(0)} ms · 命中理由：${h(hit.reasons.join(' / '))} · 来源：${h(src)}。本次仅试查，不代表已送入对话或被助手采用。</small>`)}</div>`;
        }
      }else{
        const extra=sameIdDiffVer?`（命中了同记录的 v${sameIdDiffVer.item.version}，与当前查看的 v${a.version} 版本不同）`:'';
        const semTitle=stats.degraded?'本次未找到这条记录，且语义检索没能完成':anySemantic?'本次未找到这条记录（其他结果有语义命中）':'本次未找到这条记录，且未出现语义命中依据';
        leadCard=`<div class="probe-verdict warn"><b>${semTitle}</b><p class="muted">共返回 ${hits.length} 条 · ${stats.ms.toFixed(0)} ms。${extra}${stats.degraded?'接口未返回具体降级原因（不臆测），可去设置核对开关、索引与服务连接。':'可调整查询词重试，或检查语义开关与本空间向量覆盖。'}</p><div class="actions">${btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:this.page},'slim primary')}${btn('查看注入回执与快照排查','checkReceipts',{id:a.id,version:Number(a.version)},'slim')}</div></div>`;
      }
      const renderHit=(v,i)=>{
        const src=v.item.source?prose(translate(v.item.source,v.item.source),80):'未记录来源';
        const cos=v.cos>0?` · 语义 ${v.cos.toFixed(2)}`:'';
        const semTag=hasSem(v)?badge('语义命中'):'';
        const action=v.item.shared?badge('跨空间只读来源 · '+v.item.space):v.item.id===a.id?badge('当前查看记录'):detailButton(v.item.id,'打开依据');
        return `<div class="item"><div class="row"><b>#${i+1} ${h(prose(v.item.claim,80))}</b><div class="actions">${semTag}<small>v${v.item.version}</small></div></div><small>命中理由：${h(v.reasons.join(' / '))}${cos} · 来源：${h(src)}</small><div class="actions">${action}</div></div>`;
      };
      out.innerHTML=compareBox+leadCard+(hits.length?`<details class="panel"><summary>查看本次返回的 ${hits.length} 条依据</summary>${hits.map(renderHit).join('')}</details>`:'');
      return;
    }
    case 'topPulse':{
      const q=String(a.q||'').trim();
      if(!q){this.notice('请输入查询词再发射星海脉冲');return}
      const {rev,library,space}=this;
      const [{hits,stats},revData]=await Promise.all([this.req('search',{q}),this.req('review').catch(e=>{if(e?.authExpired)throw e;return {receipts:[],events:[]}})]);
      if(this.rev!==rev||this.library!==library||this.space!==space)return;
      const qHasSec=hasSecret(q);
      const anySemantic=hits.some(v=>Array.isArray(v.reasons)&&v.reasons.includes('语义'));
      this._lastSearchSnap={
        library,space,fromPage:'atlas',fromFilter:{},
        q:qHasSec?'':q,qMasked:qHasSec,targetId:hits[0]?.item?.id||null,targetVersion:hits[0]?.item?.version??null,
        prevStats:{degraded:!!stats.degraded,targetSemanticHit:false,anySemanticHit:anySemantic,hitsCount:hits.length,ms:stats.ms}
      };
      this.pulseTrace={q:qHasSec?'':q,hits,stats,receipts:revData.receipts||[],events:revData.events||[],library,space};
      if(this.page!=='atlas'){
        this.page='atlas';
        if(hits[0]?.item?.id)this.map={...this.map,focus:hits[0].item.id};
        return this.refresh();
      }
      if(hits[0]?.item?.id)this.scene?.setFocus?.(hits[0].item.id);
      this.renderPulseHud();
      return;
    }
    case 'search':{
      const {rev,library,space}=this;
      const prevReturn=this._returnFromTrouble&&this._returnFromTrouble.library===library&&this._returnFromTrouble.space===space&&this._returnFromTrouble.fromPage==='recall'?this._returnFromTrouble:null;
      const {hits,stats}=await this.req('search',a);
      if(this.rev!==rev||this.library!==library||this.space!==space)return;
      this._returnFromTrouble=null;
      const hasSem=v=>Array.isArray(v.reasons)&&v.reasons.includes('语义');
      const anySemantic=hits.some(hasSem);
      const qHasSec=hasSecret(a.q);
      this._lastSearchSnap={
        library,space,fromPage:'recall',fromFilter:{},
        q:qHasSec?'':a.q,qMasked:qHasSec,
        targetId:null,targetVersion:null,
        prevStats:{degraded:!!stats.degraded,targetSemanticHit:false,anySemanticHit:anySemantic,hitsCount:hits.length,ms:stats.ms}
      };
      let semBanner='';
      if(stats.degraded){
        semBanner=`<div class="probe-verdict warn"><b>语义检索这次没能完成（已降级，保留词面/时间/关系可用结果）</b><p class="muted">接口未返回具体降级原因（不臆测），可前往设置逐项核对后再返回复查。</p><div class="actions">${btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:'recall'},'slim primary')}</div></div>`;
      }else if(anySemantic){
        semBanner=`<div class="probe-verdict ok"><b>本次查找已出现语义命中</b><small>（未报告降级，且命中理由包含「语义」。）</small></div>`;
      }else{
        semBanner=`<div class="probe-verdict muted-box"><b>本次未出现语义命中依据</b><p class="muted">未报告降级不代表已使用语义（可能开关未开、当前空间尚无活动向量索引，或主要靠词面/时间/关系找到）。</p><div class="actions">${btn('检查语义检索','openTrouble',{kind:'semantic',fromPage:'recall'},'slim')}</div></div>`;
      }
      const compareBox=prevReturn&&!prevReturn.qMasked&&prevReturn.q===a.q
        ?`<div class="note"><b>同问题复查对照（前次与本次分开记录）：</b>前次「${prevReturn.prevStats?.degraded?'语义未完成（已降级）':prevReturn.prevStats?.anySemanticHit?'已有语义命中':'未出现语义命中'}」（${prevReturn.prevStats?.hitsCount??0} 条）→ 本次「${stats.degraded?'语义仍未完成（已降级）':anySemantic?'已出现语义命中':'未出现语义命中'}」（${hits.length} 条）。</div>`
        :'';
      const note='<small>这是一次检索，不代表已送入对话或被助手采用；要确认交付情况请看下方回执与快照排查。</small>';
      this.$('#hits').innerHTML=tag(stats.ms.toFixed(1)+' ms',stats.degraded?'已降级 · '+hits.length+' 条':anySemantic?'含语义命中 · '+hits.length+' 条':hits.length+' 条')+compareBox+semBanner+note+(hits.map(v=>`<div class="item"><div class="row"><b>${h(prose(v.item.claim,120))}</b>${hasSem(v)?badge('语义命中'):''}</div><p>${h(prose(v.item.body,260))}</p><small>命中理由：${h(v.reasons.join(' / '))}${v.cos>0?' · 语义 '+v.cos.toFixed(2):''} · 综合 ${v.score.toFixed(3)} · 来源 ${h(v.item.source?prose(translate(v.item.source,v.item.source),80):'未记录来源')}</small>${v.item.shared?badge('跨空间只读来源 · '+v.item.space):detailButton(v.item.id,'查看依据')}</div>`).join('')||empty('本次未找到相关记录','可换用更接近原文的关键词，或点上方按钮检查语义开关与本空间向量覆盖。'));
      return;
    }
    default:return this.change(op,a);
  }
};
Desk.prototype.applyDocPrefill=function(pf){
  const panel=this.$('#add'),f=this.$('form[data-op="docs"]'),noteEl=this.$('#doc-update-note');
  if(!panel||!f)return;
  panel.hidden=false;panel.open=true;
  f.elements.source.value=pf.source||'';
  f.elements.title.value=pf.title||'';
  f.elements.version.value=pf.version!=null?String(pf.version):'';
  f.elements.body.value=pf.body||'';
  this._docUpdateSourceId=pf.id||null;
  this._docUpdateLock={id:pf.id,source:pf._rawSource??pf.source,version:Number(pf.version),maskedSource:!!pf.hasSecretSource};
  if(pf.hasSecretSource){
    f.elements.source.readOnly=false;f.elements.version.readOnly=true;
  }else{
    f.elements.source.readOnly=true;f.elements.version.readOnly=true;
  }
  const errEl=f.querySelector?.('.form-error');if(errEl){errEl.hidden=true;errEl.innerHTML=''}
  const warnNotes=[
    pf.hasSecretSource?'原来源编号含疑似敏感字段，为防外露未自动预填，也禁止提交遮蔽文本；已锁定原资料版本并在提交前于内存中核对来源编号，若输入其他来源将被拦截不会覆盖。请手动输入原来源编号后提交，或点击「取消更新」退出当前更新。':'已锁定来源编号与基准版本号（v'+pf.version+'），避免误覆盖其他资料；如需改更新其他资料，请先点「取消更新」。',
    pf.hasSecretTitle?'原标题含疑似敏感字段，已留空请手动输入安全标题。':'',
    pf.hasSecretBody?'原正文含疑似敏感字段，已留空避免明文预填，请手动核对输入更新后的正文。':''
  ].filter(Boolean).join(' ');
  if(noteEl){
    noteEl.innerHTML=`<div class="probe-verdict muted-box"><div class="row"><b>正在核对更新同来源资料：${h(pf.sourceDisplay||prose(pf.source||'',60))}（当前基准 v${h(pf.version)}）</b><div class="actions">${pf.id?btn('查看当前版本资料','inspect',{id:pf.id},'slim'):''}${btn('取消更新','cancelDocUpdate',{},'slim')}</div></div><small>${h(warnNotes)}</small></div>`;
    noteEl.hidden=false;
  }
  panel.scrollIntoView?.({behavior:'smooth',block:'nearest'});
  (pf.hasSecretSource?f.elements.source:pf.hasSecretTitle?f.elements.title:f.elements.body).focus?.();
  this.notice(pf.hasSecretSource?'原来源含疑似敏感字段，未自动预填，请手动核对':'已锁定同来源资料信息，请核对修改后提交');
};
