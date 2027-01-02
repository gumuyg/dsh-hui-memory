import {requireOk,now,tx,hash,uid} from './db.mjs';

const queryTimeout=6000;
export const coldQueryTimeout=12000;
export const groups={
  memory:{lambda:[.00016,.000001,.03,'每小时衰减率','调高会更快沉淀'],deep:[.2,.05,.8,'深层线','低于此值降低排序'],floor:[.05,.001,.19,'触底线','触底后仅历史可见'],gain:[.15,.01,.5,'有效反馈增益','只结算有来源的反馈']},
  recall:{tokens:[1600,256,4096,'召回总预算','按 UTF-8 字节保守限制，不含独立身份段'],core:[260,0,1024,'旧接口人格池','仅供旧式投递使用，逐轮身份上限在设置页调整'],cards:[210,0,1024,'主题卡','仅选择相关卡片'],memory:[440,0,3072,'任务记忆','含有向授权的只读证据'],internal:[200,0,1024,'内部资料','任务及对话片段'],external:[200,0,1024,'外部资料','导入的知识片段'],k:[8,1,30,'候选数量','各池独立截断'],similarity:[.56,.25,.95,'向量阈值','提高可减少无关结果'],cooldown:[3,0,30,'重复冷却轮次','同版本命中在冷却期内不重复注入']},
  replay:{batch:[128,1,512,'每批最多记录','越小占用写锁越短'],hours:[24,1,720,'结算间隔（小时）','有新反馈则提前结算'],explore:[.1,0,.4,'深度探索比例','保留低频记忆的评估机会'],limit:[12,1,40,'深度回放名额','按价值与多样性组合']},
  brain:{days:[90,1,730,'卡片有效天数','过期后需重新提炼'],threshold:[.55,0,1,'主题卡置信下限','低可信建议保留待审']},
  docs:{chunk:[640,80,1600,'片段字符上限','先按段落和句子拆分'],facts:[6,1,24,'每份资料提炼上限','仅采用可定位原句']},
  reflection:{events:[80,1,300,'每次消费上限','游标按处理顺序提交'],daily:[5,1,5,'滚动 24 小时自动调整上限','手动确认不占用自动成长额度'],interval:[30,0,86400,'最短间隔（秒）','限制重复诊断'],ttl:[86400,60,604800,'方案有效时间（秒）','过期需重新预览']},
  atlas:{embedded:[1000,1000,3000,'内嵌节点上限','支持 1000、2000、3000'],full:[5000,5000,20000,'独立节点上限','支持 5000、10000、20000']},
  resources:{queryTimeout:[queryTimeout,queryTimeout,queryTimeout,'语义检索等待上限（毫秒）',`含排队。确认未驻留时单次最多等待 ${coldQueryTimeout/1000} 秒，超时仅使用词面、时间与关系`],timeout:[165000,1000,180000,'请求超时（毫秒）','到时回退词面检索'],batch:[8,8,8,'嵌入批量','小批次节省内存'],keep:[300,0,3600,'模型保留秒数','0 表示请求后释放'],context:[8192,2048,131072,'上下文窗口','仅在已核模型、宿主和内置窗口均不可用时回退'],reserve:[4096,1024,130048,'系统与生成预留','包含历史、工具和输出'],coreBytes:[3584,0,8192,'独立核心预算（字节）','只用于已审核身份，含包装。超出上限或剩余窗口时整段暂缓，0 表示关闭'],online:[0,0,1,'允许本机语义查询','仅调用固定版本的本机 BGE-M3']},
};
export const defaults=Object.fromEntries(Object.entries(groups).map(([name,fields])=>[name,Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v[0]]))]));
function merge(base,patch){
  const result={...base};
  for(const [key,value] of Object.entries(patch)){
    requireOk(Object.hasOwn(groups,key)&&value&&typeof value==='object'&&!Array.isArray(value),'无效的模块设置');
    result[key]={...base[key],...value};
  }
  return result;
}
export function settings(s){
  const result=merge(merge(defaults,s.library?.setting('config',{})||{}),s.get('config',{}));
  const coreBytes=s.library?.setting('coreBytes',result.resources.coreBytes)??result.resources.coreBytes;
  result.resources={...result.resources,coreBytes,batch:8,queryTimeout};
  result.reflection={...result.reflection,daily:Math.min(result.reflection.daily,5)};
  validate(result);return result;
}
function validate(cfg){
  for(const [name,g] of Object.entries(cfg)){
    requireOk(Object.hasOwn(groups,name)&&g&&typeof g==='object'&&Object.keys(g).length===Object.keys(groups[name]).length,'无效的模块设置');
    for(const [k,n] of Object.entries(g)){
      requireOk(Object.hasOwn(groups[name],k),'未知设置');
      // 旧库和撤销历史保留 4500，运行时由 settings 统一覆盖固定期限。
      if(name==='resources'&&k==='queryTimeout'&&n===4500)continue;
      const [d,min,max]=groups[name][k];
      requireOk(Number.isFinite(n)&&n>=min&&n<=max&&(!Number.isInteger(d)||Number.isInteger(n)),k+' 超出设置范围');
    }
  }
  const r=cfg.recall;
  requireOk(cfg.memory.floor<cfg.memory.deep,'触底线应低于深层线');
  requireOk(r.core+r.memory+r.cards+r.internal+r.external<=r.tokens,'各记忆池预算之和超出总预算');
  requireOk(r.tokens+cfg.resources.reserve<=cfg.resources.context,'上下文预留不足');
  requireOk([1000,2000,3000].includes(cfg.atlas.embedded)&&[5000,10000,20000].includes(cfg.atlas.full),'非法渲染档位');
}
// 先取修订号再读取表单，遇到并发提交最多要求重读，旧表单不能带上新修订号。
export function configuration(s,choices){
  const lib=s.library;
  const global=hash([lib.home,lib.setting('configRev'),lib.setting('config'),lib.setting('coreBytes')]);
  const config=hash([global,s.id,s.get('configRev'),s.get('config')]);
  const attention=hash([lib.home,s.id,s.get('attentionRev'),s.get('attention')]);
  return {rev:{global,config,attention},cfg:settings(s),attention:choices?.(s)};
}
export class ConfigConflict extends Error {
  constructor(latest){
    super('设置已在其他窗口更改，请核对最新值后再保存');
    this.latest=latest;
  }
}
function checkRev(s,key,expected,choices){
  if(expected===undefined)return;
  const latest=configuration(s,choices);
  if(expected!==latest.rev[key])throw new ConfigConflict(latest);
}
export function saveAttention(s,a,attention,choices){
  return s.atomic(()=>{
    checkRev(s,'attention',a.expectedRev,choices);
    const saved=attention(s,a);
    s.set('attentionRev',uid());
    return a.expectedRev===undefined?saved:{...saved,rev:configuration(s,choices).rev.attention};
  });
}
export function configure(lib,s,patch,global=false,reset=false,expectedRev){
  const key='config';
  const read=(k,d)=>global?lib.setting(k,d):s.get(k,d);
  const save=(k,v)=>global?lib.save(k,v):s.set(k,v);
  const write=()=>{
    const scope=global?'global':'config';
    checkRev(s,scope,expectedRev);
    const prior=read(key,{}), history=read('configLog',[]),last=history.at(-1);
    const next=reset==='undo'?last?.before:reset?{}:merge(prior,patch||{});
    requireOk(next&&Object.keys(next).every(k=>Object.hasOwn(groups,k)),'没有可恢复的配置或包含未知项');
    requireOk(global||!Object.hasOwn(next,'resources'),'资源设置由全局管理');
    const entry={at:now(),before:prior,keys:Object.keys(next)};
    const base=global?defaults:merge(defaults,lib.setting('config',{}));
    const cfg=merge(base,next);
    validate(cfg);
    for(const name of Object.keys(next))next[name]={...cfg[name]};
    if(global){
      // 3.4 严格检查七键 resources，新增上限单独存储，连同撤销记录在同一事务中更新。
      entry.coreBytes=read('coreBytes',defaults.resources.coreBytes);
      const coreBytes=reset==='undo'?last.coreBytes:reset?defaults.resources.coreBytes:patch?.resources?.coreBytes;
      for(const {id} of lib.all())validate(merge(cfg,lib.space(id).get('config',{})));
      if(next.resources)delete next.resources.coreBytes;
      if(coreBytes!==undefined||reset)save('coreBytes',coreBytes??defaults.resources.coreBytes);
    }
    save('configLog',[...history.slice(-19),entry]);
    save(key,next);
    save('configRev',uid());
    if(!global)s.event('config','save',null,{modules:Object.keys(next)});
    if(expectedRev===undefined)return settings(s);
    const {cfg:updated,rev}=configuration(s);
    return {...updated,rev:rev[scope]};
  };
  // 库级资源与空间预算互相约束，所有写入按注册库、空间的顺序加锁。
  return tx(lib.db,()=>global?write():s.atomic(write));
}

