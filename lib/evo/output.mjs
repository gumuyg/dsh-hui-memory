// DSH 的模型流同时包含工具、推理、用量和文本。只修正文本块，不吞掉调度工具所需的结构化块。
const hidden=e=>e.internal||e.toolCallId!=null||e.tool_call_id!=null||e.source?.kind==='hui-memory'||
  ['reasoning','analysis','tool','internal','debug'].includes(e.channel);
export const visible=e=>e?.role==='assistant'&&e.type==='text-delta'&&!hidden(e)&&typeof e.text==='string'?e.text:'';
const tags=[
  ['<think>','</think>'],['<analysis>','</analysis>'],['<tool_calls>','</tool_calls>'],
  ['<tool_call>','</tool_call>'],['<｜DSML｜function_calls>','</｜DSML｜function_calls>'],
  ['<|DSML|function_calls>','</|DSML|function_calls>'],['<|tool_calls_section_begin|>','<|tool_calls_section_end|>']
];
function parser(){
  let pending='',end='',fence=false,lineStart=true;
  return (part='',final=false)=>{
    pending+=part;
    let answer='';
    while(pending){
      if(end){
        const pos=pending.indexOf(end);
        if(pos<0){pending=pending.slice(-(end.length-1));break}
        pending=pending.slice(pos+end.length);end='';lineStart=true;continue;
      }
      if(lineStart){
        const prefix=pending.trimStart();
        const lead=pending.slice(0,pending.length-prefix.length);
        if(!prefix){answer+=pending;pending='';break}
        if(prefix==='`'||prefix==='``')break;
        if(prefix.startsWith('```'))fence=!fence;
        if(!fence){
          const match=tags.find(([a])=>prefix.startsWith(a));
          if(match){end=match[1];pending=prefix.slice(match[0].length);continue}
          if(tags.some(([a])=>a.startsWith(prefix))){pending=prefix;answer+=lead;break}
        }
      }
      if(!fence&&!lineStart&&pending[0]==='<'){
        const hiddenTag=tags.find(([a])=>pending.startsWith(a)&&(a!=='<tool_call>'||/^<tool_call>\s*[\[{]/.test(pending)));
        if(hiddenTag){end=hiddenTag[1];pending=pending.slice(hiddenTag[0].length);continue}
        if(tags.some(([a])=>a.startsWith(pending)&&a!==pending)||!final&&/^<tool_call>\s*$/.test(pending))break;
      }
      const marker=fence?-1:pending.indexOf('<',1);
      const i=pending.indexOf('\n');
      if(marker>0&&(i<0||marker<i)){
        answer+=pending.slice(0,marker);pending=pending.slice(marker);lineStart=false;continue;
      }
      const n=i<0?pending.length:i+1;
      answer+=pending.slice(0,n);pending=pending.slice(n);lineStart=i>=0;
    }
    if(final){
      if(!end&&['<','`','``'].includes(pending)){answer+=pending;pending=''}
      lineStart=true;
    }
    return answer;
  };
}
export function publicMessage(message){
  if(message?.role!=='assistant'||hidden(message)||!Array.isArray(message.content))return '';
  const read=parser();
  return message.content.filter(b=>b.type==='text'&&typeof b.text==='string'&&!hidden(b))
    .map(b=>read(b.text,true)).filter(Boolean).join('\n').trim();
}
export async function* guardStream(source){
  const states=new Map();
  let continuation;
  function start(key,kind,hide){
    const state={kind,hidden:hide,read:continuation||parser(),text:'',received:false};
    if(kind==='text'&&!hide)continuation=null;
    states.set(key,state);return state;
  }
  for await(const c of source){
    const key=c.index??0;
    if(c.type==='block-start'){
      start(key,c.blockType,hidden(c));
    }
    if(c.type==='text-delta'){
      const state=states.get(key)||start(key,'text',false);
      const text=hidden(c)||state.hidden||state.kind!=='text'?'':state.read(c.text);
      state.received=true;state.text+=text;
      if(text)yield {type:'text-delta',index:key,text};
      continue;
    }
    if(c.type==='block-end'){
      const state=states.get(key);states.delete(key);
      if(c.block?.type==='text'){
        const hide=hidden(c)||hidden(c.block)||state?.hidden;
        const read=state?.read||continuation||parser();
        const tail=!hide&&state?.received?read('',true):'';
        if(tail)yield {type:'text-delta',index:key,text:tail};
        const text=hide?'':state?.received?state.text+tail:read(c.block.text,true);
        if(!hide)continuation=read;
        yield {type:'block-end',index:key,block:{type:'text',text}};continue;
      }
    }
    yield c;
  }
}
export function protectOutput(options,next,bound=false){
  const own=bound||options.messages?.some(m=>m.source?.kind==='hui-memory')||
    options.tools?.some?.(t=>t.name==='hui_recall');
  return own?guardStream(next()):next();
}

