import test from 'node:test';
import assert from 'node:assert/strict';
import {visible} from '../../lib/evo/recall.mjs';

test('带工具、推理与内部标记的文本增量不能当成普通回复',()=>{
  const event={role:'assistant',type:'text-delta',text:'{"query":"文档"}'};
  for(const meta of [{toolCallId:'call-1'},{channel:'reasoning'},{source:{kind:'hui-memory'}},{internal:true}]){
    assert.equal(visible({...event,...meta}),'');
  }
  assert.equal(visible(event),event.text);
});

import {guardStream,publicMessage,protectOutput} from '../../lib/evo/output.mjs';
test('跨分片工具包装不进入可见文本或最终块，真实工具增量照常送往宿主',async()=>{
  const call={type:'tool-call-delta',index:2,id:'a',argumentsDelta:'{"x":1}'};
  const parts=['回答\n<tool','_call>{"hidden":"x"}</too','l_call>继续\n','引用 <tool_call> 示例\n','```xml\n<tool_call>示例</tool_call>\n```\n'];
  const events=[{type:'block-start',index:1,blockType:'text'},...parts.map(text=>({type:'text-delta',index:1,text})),
    {index:1,type:'text-delta',toolCallId:'a',text:'残片'},call,
    {type:'block-end',index:1,block:{type:'text',text:parts.join('')+'残片'}},{type:'finish',reason:{kind:'stop'}}];
  const safe=await Array.fromAsync(protectOutput({tools:[{name:'hui_recall'}]},()=>events));
  const reply=safe.filter(x=>x.type==='text-delta').map(x=>x.text).join('');
  assert.equal(reply,'回答\n继续\n'+parts.slice(3).join(''));
  assert.equal(safe.at(-2).block.text,reply);assert.ok(safe.includes(call));
  assert.equal(protectOutput({},()=>events),events);
  assert.equal(publicMessage({role:'assistant',content:[{type:'tool-call',text:'x'},{type:'text',text:'公开\n<tool_call>残片'}]}),'公开');
});

test('孤立符号保留，拆分到相邻文本块的调用内容不能进入资料',async()=>{
  for(const text of ['<','`','``']){
    const events=[{type:'text-delta',index:0,text},{type:'block-end',index:0,block:{type:'text',text}}];
    const parts=await Array.fromAsync(guardStream(events));
    assert.equal(parts.at(-1).block.text,text);
    assert.equal(parts[0].text,text);
    assert.equal(publicMessage({role:'assistant',content:[{type:'text',text}]}),text);
  }
  const content=['公开\n<tool_','call>不可见</tool_call>','可见'].map(text=>({type:'text',text}));
  assert.equal(publicMessage({role:'assistant',content}).replaceAll('\n',''),'公开可见');
});
test('多个独立文本块中的工具片段既不流出也不被动作条保存',async()=>{
  const parts=['第一句','<tool_','call>隐去','敏感尾巴</tool_call>第二句','<｜DSML｜function_calls>内部','参数</｜DSML｜function_calls>第三句'];
  const content=parts.map(text=>({type:'text',text}));
  const events=content.flatMap((block,index)=>[{type:'block-start',index,blockType:'text'},{type:'text-delta',index,text:block.text},{type:'block-end',index,block}]);
  const safe=await Array.fromAsync(guardStream(events));
  assert.equal(safe.filter(x=>x.type==='text-delta').map(x=>x.text).join(''),'第一句第二句第三句');
  assert.equal(safe.filter(x=>x.type==='block-end').map(x=>x.block.text).join(''),'第一句第二句第三句');
  assert.equal(publicMessage({role:'assistant',content}),'第一句\n第二句\n第三句');
});
