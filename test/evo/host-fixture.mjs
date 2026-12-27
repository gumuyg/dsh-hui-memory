// 只在独立 DSH 测试宿主注册，拒绝读取真实工作区或正式服务。
import {writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
const root=process.cwd();
const report=data=>writeFileSync(join(root,'result.json'),JSON.stringify(data,null,2));
export const name='hui-lab';
export function apply(ctx){
  if(process.env.HUI_RC_TEST!=='1'||resolve(process.env.HUI_REVIEW_HOME)!==resolve(root,'fixture')||!existsSync('fixture/registry.db'))throw Error('需要专用联调目录');
  report({stage:'mounted'});
  ctx.inject(['llm','agents','agentLoop'],c=>{
    const llm=c.get('llm'),agents=c.get('agents'),model='qwen2.5:1.5b',provider='hui-lab';
    const prompts=['青岚项目的代号是什么？只回答代号。','请只回答收到。'];

    async function start(){
      const {LlmAdapter,createUserMessage}=await import(pathToFileURL(join(process.resourcesPath,'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js')).href);
      let test=null;
      class Fixture extends LlmAdapter {
        async *stream(options){
          const msgs=options.messages,question=msgs.findLast(m=>m.source?.kind==='user');
          const q=question?.content?.[0]?.text;
          if(!test||!prompts.includes(q))throw Error('仅限隔离样本');
          const input=msgs.filter(m=>m.source?.kind==='hui-memory');
          const context=input.flatMap(m=>m.content).map(b=>b.text).find(t=>t?.includes('白鹭'));
          const step={snapshots:input.length,ids:input.map(m=>m.id),withFact:!!context,tool:options.tools?.some(t=>t.name==='hui_recall'),pieces:0};
          test.calls.push(step);
          report(test);
          let all='';
          const delta=text=>{all+=text;return {type:'text-delta',index:0,text}};
          yield {type:'block-start',index:0,blockType:'text'};
          // 主动加入跨块的工具残片，验证 DSH 流过滤与最终持久化。
          yield delta('<tool_');yield delta('call>{"q":"LAB_SENTINEL"}</tool_call>');
          if(test.real){
            const response=await fetch('http://127.0.0.1:12648/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.any([options.signal,AbortSignal.timeout(120000)]),redirect:'error',
              body:JSON.stringify({model,stream:true,keep_alive:'30s',messages:[{role:'user',content:(context?'青岚项目的代号是白鹭。':'')+'\n'+q}],options:{temperature:0,num_predict:32,num_ctx:2048}})});
            if(!response.ok)throw Error('本机模型 '+response.status);
            let left='',done=false;
            for await (const part of response.body.pipeThrough(new TextDecoderStream())){
              const lines=(left+part).split('\n');left=lines.pop();
              for(const raw of lines)if(raw){
                const x=JSON.parse(raw);if(x.done)done=true;
                if(x.message?.content){step.pieces++;yield delta(x.message.content)}
              }
            }
            if(!done)throw Error('生成未结束');
          }else yield delta(context?'白鹭':'收到');
          yield {type:'block-end',index:0,block:{type:'text',text:all}};
          yield {type:'finish',reason:{kind:'stop'}};
        }
      }
      const remove=llm.registerAdapter([provider],new Fixture());
      report({stage:'registered'});
      const loop=setTimeout(async()=>{
        test={real:process.env.HUI_RC_TEST==='1',calls:[],stage:'creating'};report(test);
        try{
          const sessionId=randomUUID();
          const {agent}=await agents.create({sessionId,agentOptions:{provider,model,maxTokens:128},meta:{cwd:root}});
          test.stage='conversation';report(test);
          for(const text of prompts){
            agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));
            await agent.whenIdle();
          }
          const events=agent.session.snapshotEvents();
          const messages=events.filter(e=>e.type==='assistant/message').map(e=>e.data.message);
          const replies=messages.map(m=>m.content.map(b=>b.text).join(''));
          const arrivals=events.filter(e=>e.type==='user/message'&&e.data.source?.kind==='hui-memory');
          test.distinctSnapshots=new Set(test.calls.flatMap(c=>c.ids)).size;
          for(const call of test.calls)delete call.ids;
          test.stage='done';test.replies=replies;test.persisted=arrivals.length;
          test.types=events.map(e=>e.type);
          test.passed=test.distinctSnapshots===1&&messages.length===2&&arrivals.length===1&&replies[0].includes('白鹭')&&replies[1].includes('收到')&&!JSON.stringify(messages).includes('LAB_SENTINEL');
          if(!test.passed)test.issues=events.filter(e=>e.type==='turn/end').map(x=>x.data.error?.message);
          report(test);
        }catch(e){report({...test,error:e.message,stack:e.stack?.split('\n').slice(0,4)})}
        finally{test=null}
      },3000);
      c.on('dispose',()=>{clearTimeout(loop);remove()});
    }
    start().catch(e=>report({stage:'setup',error:e.message,stack:e.stack?.split('\n').slice(0,4)}));
  });
}
export default {name,apply};
