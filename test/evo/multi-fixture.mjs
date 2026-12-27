// 只在独立 DSH 测试宿主注册，拒绝读取真实工作区或正式服务。
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
const root=process.cwd();
const report=data=>writeFileSync(join(root,'result.json'),JSON.stringify(data,null,2));
export const name='hui-lab';
export function apply(ctx){
  if(process.env.HUI_RC_TEST!=='1'||resolve(process.env.HUI_REVIEW_HOME)!==resolve(root,'fixture')||!existsSync('fixture/hub.json'))throw Error('需要专用联调目录');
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
          const allText=JSON.stringify(input);
          const context=['白鹭','玄鸟'].find(k=>allText.includes(k));
          if(context&&allText.includes(context==='白鹭'?'玄鸟':'白鹭'))throw Error('混库');
          const step={refs:input.map(m=>m.id),snapshots:input.length,tool:options.tools?.some(t=>t.name==='hui_recall'),context};
          test.calls.push(step);
          report(test);
          let all='';
          const delta=text=>{all+=text;return {type:'text-delta',index:0,text}};
          yield {type:'block-start',index:0,blockType:'text'};
          // 主动加入跨块的工具残片，验证 DSH 流过滤与最终持久化。
          yield delta('<tool_');yield delta('call>{"q":"LAB_SENTINEL"}</tool_call>');
          yield delta(q===prompts[1]?'收到':context||'未命中');
          yield {type:'block-end',index:0,block:{type:'text',text:all}};
          yield {type:'finish',reason:{kind:'stop'}};
        }
      }
      const remove=llm.registerAdapter([provider],new Fixture());
      report({stage:'registered'});
      const loop=setTimeout(async()=>{
        test={backend:'DSH test adapter',calls:[],stage:'creating'};report(test);
        try{
          test.sessions=await Promise.all(['project','role'].map(async id=>{
            const {agent}=await agents.create({sessionId:randomUUID(),agentOptions:{provider,model,maxTokens:128},meta:{cwd:join(root,'fixture',id)}});
            for(const text of prompts){
              agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));
              await agent.whenIdle();
            }
            const events=agent.session.snapshotEvents();
            const messages=events.filter(e=>e.type==='assistant/message').map(e=>e.data.message);
            const replies=messages.map(m=>m.content.map(b=>b.text).join(''));
            const arrivals=events.filter(e=>e.type==='user/message'&&e.data.source?.kind==='hui-memory').length;
            // 调用动作条使用的同一条宿主路由。此目录仅含两个合成会话。
            const url=readFileSync(join(root,'out'),'utf8').match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\S*)/)[1];
            const entry=await fetch(url,{redirect:'manual'});
            const cookie=entry.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
            const save=async library=>{
              const res=await fetch(new URL('/hui-memory/doc-from-message',url),{method:'POST',redirect:'error',
                headers:{'Content-Type':'application/json',Cookie:cookie,Origin:new URL(url).origin},body:JSON.stringify({sessionId:agent.session.id,messageId:messages[0]?.id,library})});
              return res.status;
            };
            const denied=await save(id==='project'?'role':'project'),saved=await save(id);
            const passed=denied===400&&saved===200&&arrivals===1&&replies.length===2&&replies[0]===(id==='project'?'白鹭':'玄鸟')&&replies[1]==='收到'&&!JSON.stringify(messages).includes('LAB_SENTINEL');
            return {id,replies,arrivals,saved,denied,passed};
          }));
          test.stage='done';test.passed=test.sessions.every(a=>a.passed)&&test.calls.every(a=>a.tool)&&new Set(test.calls.flatMap(a=>a.refs)).size===2;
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
