import {settings} from './options.mjs';
import {terms} from './db.mjs';
import {resources} from './resources.mjs';

const size=v=>Buffer.byteLength(typeof v==='string'?v:JSON.stringify(v??''));
const healthy=resources();
// 未取得宿主分词器时按字节计上界。额外保留消息包装与不可见工具模板的余量。
export function context(resource,{task='',history=[],tools=[],system='',workspace=false,related=0,tight=false,output=0}={}){
  const window=resource.context;
  const used=size(task)+size(history)+size(tools)+size(system)+32*(history.length+tools.length+2);
  const free=Math.max(0,window-used-Math.max(resource.reserve,output+512));
  const toolsUsed=history.filter(m=>m.role==='tool'||m.content?.some?.(b=>b.type==='tool-call')).length;
  const steps=task.split(/[。？！\n；]/).filter(t=>t.trim()).length;
  const score=Number(workspace)+Math.min(2,related)+Number(task.length>=120)+Number(steps>=3)+
    Number(toolsUsed+tools.length>0)+Number(history.length>=8)+Number(/比较|分析|计划|排查|验证|设计|追溯|实现/.test(task));
  const level=tight||score<3?'light':score<6?'standard':'deep';
  const want={light:tight?500:850,standard:2200,deep:4800}[level];
  return {level,tokens:Math.min(want,Math.floor(window*.15),free),window,used,free,score,tight};
}
export function planFor(s,task,decision,last,selection){
  const resource={...settings(s).resources};
  const known=s.get('models')?.items.find(x=>x.enabled&&x.checked&&x.model===selection?.model&&x.provider===selection?.provider);
  if(known)resource.context=known.context;
  if(Number.isSafeInteger(selection?.contextWindow))resource.context=Math.min(resource.context,selection.contextWindow);
  const history=decision.messages.filter(m=>m!==last),recent=size(history)?JSON.stringify(history.slice(-8)):'';
  const related=Math.min(2,terms(task.slice(0,250)).filter(t=>t.length>1&&recent.includes(t)).length);
  return context(resource,{task,history,related,workspace:!!s.library.entry?.workspace,tight:!healthy(),
    tools:Array.isArray(decision.tools)?decision.tools:[],system:decision.system||'',output:selection?.maxTokens||0});
}

