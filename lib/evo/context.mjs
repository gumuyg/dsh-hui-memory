import {settings} from './options.mjs';
import {terms,hash} from './db.mjs';
import {resources} from './resources.mjs';

const size=v=>Buffer.byteLength(typeof v==='string'?v:JSON.stringify(v??''));
const healthy=resources();
export const prefixOf=messages=>hash(messages);
// 未取得宿主分词器时按字节计上界。额外保留消息包装与不可见工具模板的余量。
export function context(resource,{task='',history=[],tools=[],system='',workspace=false,related=0,tight=false,output=0,measured=0}={}){
  const window=resource.context;
  const visible=size(task)+size(history)+size(tools)+size(system)+32*(history.length+tools.length+2);
  const used=Math.max(visible,Number.isSafeInteger(measured)?measured+size(task)+64:0);
  const free=Math.max(0,window-used-Math.max(resource.reserve,output+512));
  const toolsUsed=history.filter(m=>m.role==='tool'||m.content?.some?.(b=>b.type==='tool-call')).length;
  const steps=task.split(/[。？！\n；]/).filter(t=>t.trim()).length;
  const score=Number(workspace)+Math.min(2,related)+Number(task.length>=120)+Number(steps>=3)+
    Number(toolsUsed+tools.length>0)+Number(history.length>=8)+Number(/比较|分析|计划|排查|验证|设计|追溯|实现/.test(task));
  const level=tight||score<3?'light':score<6?'standard':'deep';
  const want={light:tight?500:850,standard:2200,deep:4800}[level];
  return {level,tokens:Math.min(want,Math.floor(window*.15),free),window,used,free,score,tight};
}
export function windowFor(s,selection,fallback){
  const known=s.get('models')?.items.find(x=>x.enabled&&x.checked&&x.model===selection?.model&&x.provider===selection?.provider);
  if(known)return known.context;
  if(Number.isSafeInteger(selection?.contextWindow)&&selection.contextWindow>0)return selection.contextWindow;
  // 仅给已知官方路由取保守窗口，不按同名模型推断第三方端点。
  if(['deepseek-account','deepseek-official','deepseek'].includes(selection?.provider)&&
    ['deepseek-flash','deepseek-v4-flash','deepseek-v4-pro'].includes(selection.model))return 131072;
  return fallback;
}
export function planFor(s,task,decision,last,selection,meter){
  const cfg=settings(s),resource={...cfg.resources};
  resource.context=windowFor(s,selection,resource.context);
  const history=decision.messages.filter(m=>m!==last),recent=size(history)?JSON.stringify(history.slice(-8)):'';
  const related=Math.min(2,terms(task.slice(0,250)).filter(t=>t.length>1&&recent.includes(t)).length);
  const measured=meter&&meter.model===selection?.model&&meter.provider===selection?.provider&&meter.count<=decision.messages.length?meter.total:0;
  // 前缀一致才可用上次实测覆盖旧历史。其余新增消息和工具仍计入上界。
  const match=measured>0&&meter.prefix&&meter.prefix===prefixOf(decision.messages.slice(0,meter.count))&&meter.count<=history.length;
  const delta=match?history.slice(meter.count):history;
  const plan=context(resource,{task,history:delta,related,measured:match?measured+size(delta)+size(decision.tools)+size(decision.system)+32*delta.length:0,workspace:!!s.library.entry?.workspace,tight:!healthy(),
    tools:Array.isArray(decision.tools)?decision.tools:[],system:decision.system||'',output:selection?.maxTokens||0});
  plan.measured=match?measured:0;plan.estimated=!match;plan.tokens=Math.min(plan.tokens,cfg.recall.tokens);
  return plan;
}

