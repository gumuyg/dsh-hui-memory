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
    const llm=c.get('llm'),agents=c.get('agents'),model='agnes-3.0-flash',provider='hui-lab';
    const prompts=['青岚项目的代号是什么？只回答代号。','请调用一次 hui_stat 获取空间统计，拿到工具结果后以收到开头，分三行用八十个汉字介绍湖边自然风光。'];

    async function start(){
      const {LlmAdapter,createUserMessage,createAssistantMessage}=await import(pathToFileURL(join(process.resourcesPath,'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js')).href);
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
          // 仅转交固定合成消息。所有真实工具均被剔除，惟一例外为当前样本空间的只读统计。
          const provider='agnes',messages=[];
          const user=text=>createUserMessage({source:{kind:'user'},content:[{type:'text',text}]});
          for(let i=0;i<48;i++){
            messages.push(user('第'+(i+1)+'站，观察湖面、山林与候鸟。记录沿岸的高度和距离，小组完成取样后按序封存。'.repeat(2)),
              createAssistantMessage({source:{provider,model},content:[{type:'text',text:'第'+(i+1)+'站已登记，沿途的编号和时间已复核。'}]}));
          }
          const tool=options.tools?.find(t=>t.name==='hui_stat');
          const tools=tool?[tool]:[];
          const prior=msgs.findLastIndex(m=>m.source?.kind==='user');
          const calls=msgs.slice(prior+1).filter(m=>['assistant','tool'].includes(m.role));
          if(calls.some(m=>m.role==='tool'))test.toolResult=true;
          messages.push(user((context?'青岚项目的代号是白鹭。\n':'')+q),...calls);
          step.messages=messages.length;
          const stream=llm.stream({provider,model,messages,tools,system:'使用简短中文。仅执行用户要求的只读查询，不要复述工具参数。',maxTokens:768,signal:AbortSignal.any([options.signal,AbortSignal.timeout(90000)])});
          for await(const part of stream){
            if(part.type==='text-delta')step.pieces++;
            if(part.type==='block-end'&&part.block.type==='tool-call'){
              if(part.block.name!=='hui_stat'||test.used)throw Error('不允许额外工具');
              test.used=true;
            }
            if(part.type==='finish'){
              step.finish=part.reason.kind;step.code=part.reason.failure?.code;
              report(test);
            }
            yield part;
          }
        }
      }
      const remove=llm.registerAdapter([provider],new Fixture());
      report({stage:'registered'});
      const loop=setTimeout(async()=>{
        test={real:process.env.HUI_RC_TEST==='1',calls:[],stage:'creating'};report(test);
        try{
          // 只给目录中存在的候选路由发送固定无资料探针，不指定任何新服务地址。
          const alt={provider:'minimax',model:'MiniMax-M3.1-Flash'};
          test.catalog=await llm.isModelInCatalog('agnes',model);
          test.optional={listed:false,verified:false};
          try{
            const status=test.optional;
            status.listed=await llm.isModelInCatalog(alt.provider,alt.model);
            if(status.listed){
              const messages=[createUserMessage({source:{kind:'user'},content:[{type:'text',text:'仅输出数字 719。'}]})];
              const result=llm.stream({...alt,messages,tools:[],signal:AbortSignal.timeout(30000),maxTokens:200});
              let answer='';
              for await(const p of result){
                if(p.type==='block-end'&&p.block?.type==='text')answer+=p.block.text;
                if(p.type==='finish'){
                  status.verified=p.reason.kind==='stop'&&answer.trim()==='719';
                  status.finish=p.reason.kind;status.error=p.reason.failure?.code;
                }
              }
            }
          }catch{test.optional.error='PROBE_FAILED'}
          report(test);
          const sessionId=randomUUID();
          const {agent}=await agents.create({sessionId,agentOptions:{provider,model,maxTokens:768},meta:{cwd:root}});
          test.stage='conversation';report(test);
          for(const text of prompts){
            agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));
            await agent.whenIdle();
            if(test.calls.at(-1)?.finish==='error')break;
          }
          const events=agent.session.snapshotEvents();
          const messages=events.filter(e=>e.type==='assistant/message').map(e=>e.data.message);
          const replies=messages.map(m=>m.content.map(b=>b.text).join(''));
          const arrivals=events.filter(e=>e.type==='user/message'&&e.data.source?.kind==='hui-memory');
          test.distinctSnapshots=new Set(test.calls.flatMap(c=>c.ids)).size;
          for(const call of test.calls)delete call.ids;
          test.stage='done';test.expected=replies.map(v=>v.includes('白鹭')?'代号正确':v.includes('收到')?'已回复':v?'其他':'工具');test.persisted=arrivals.length;
          test.types=events.map(e=>e.type);
          test.passed=test.distinctSnapshots===1&&test.toolResult&&test.used&&arrivals.length===1&&replies.some(x=>x.includes('白鹭'))&&replies.at(-1)?.includes('收到')&&!replies.some(x=>/hui_stat|tool_call|记忆参考/.test(x));
          test.passed=!!test.passed;
          report(test);
        }catch(e){report({...test,error:e.code||'FAIL'})}
        finally{test=null}
      },3000);
      c.on('dispose',()=>{clearTimeout(loop);remove()});
    }
    start().catch(e=>report({stage:'setup',error:e.code||'FAIL'}));
  });
}
export default {name,apply};
