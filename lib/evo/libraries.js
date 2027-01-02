const maintenanceLabel={archive:'归档',rename:'更名',create:'新建',restore:'恢复',import:'导入',backup:'备份'};
Desk.prototype.libraryPanel=async function(){
  if(!this.catalog.maintain)return '<p>物理库由独立审核台管理。切换浏览不会重绑已打开的会话。</p>';
  const r=await this.req('maintain',{action:'status'}),current=r.entries.find(x=>x.id===this.library);
  const fields=txt('name','新库名称')+txt('workspace','工作目录 · 粘贴现有文件夹的完整路径')+
    '<label>模型<select name="model">'+opt('','暂不分配')+r.models.map(x=>opt(x.key,x.label)).join('')+'</select></label>';
  const copies=r.copies.filter(x=>x.id===this.library).reverse();
  return card('物理记忆库 · '+current.name,
    '<small>'+h(current.workspace)+'</small><p>每个库独立存放数据，一个工作目录只绑定一个库。模型需要在新库重新验证。</p>'+
    '<div class="actions">'+btn('备份本库','physical',{action:'backup'})+(r.entries.length>1?btn('归档本库','physical',{action:'archive'}):'')+'</div>'+
    block('新建物理库',form('library-create',fields,'创建空库'))+
    block('修改库名',form('library-rename',txt('name','修改显示名称',current.name),'保存库名'))+
    (copies.length?block('从本库备份创建独立副本',form('library-import','<label>选择备份<select name="copy">'+copies.map(x=>opt(x.copy,x.name+' · '+date(x.at))).join('')+'</select></label>'+fields,'导入到新目录')):'')+
    (r.cold.length?block('已归档的库',r.cold.map(x=>btn('恢复 '+x.name,'physical',{id:x.id,action:'restore'})).join('')):'')+
    (r.audit.length?block('最近维护',r.audit.reverse().map(x=>'<p>'+date(x.at)+' · '+h(maintenanceLabel[x.action])+' · '+h([...r.entries,...r.cold].find(v=>v.id===x.id)?.name)+'</p>').join('')):''));
};
Desk.prototype.maintain=async function(action,data){
  const id=data.id||this.library;
  const note={archive:'归档当前库会撤销授权并暂停后台，原记录保留。',restore:'恢复此库后仍需重新授权。',backup:'将在本机保存含原文的独立备份。',import:'用本机备份创建独立副本，保持暂停。',create:'绑定这个工作目录并建立独立空库。',rename:'仅更新显示名称。'};
  if(!confirm(note[action]+'确认继续？'))return;
  const res=await this.req('maintain',{...data,action,id,confirm:id});
  this.catalog=null;this.library=action==='archive'?null:res.id;
  this.space='default';this.filter={};this.map={};
  await this.refresh();this.notice('维护完成，已重新读取库目录');
};
