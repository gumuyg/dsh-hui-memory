// 隔离 DSH 服务验证标准路由，仅输出状态类别，禁止转发原始服务响应或配置。
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const name='hui-route-probe';
export function apply(ctx){
  if(process.env.HUI_RC_TEST!=='1'||resolve(process.env.HUI_REVIEW_HOME)!==resolve('fixture'))throw Error('只允许隔离测试');
  ctx.inject(['llm','agents','agentLoop'],c=>{
    async function probe(){
      const llm=c.get('llm'),provider='minimax',model='MiniMax-M3.1-Flash';
      const result={model,listed:false,verified:false};
      const failure=e=>{
        const text=[e?.name,e?.message,e?.cause?.message,JSON.stringify(e)].join(' ').slice(0,6000);
        if(/^[A-Z0-9_]{1,36}$/.test(e?.code))result.code=e.code;
        result.category=/missing.*key|not set|no api key|require.*api key|credential.+(missing|found)|配置.*密钥|凭据.*不存在|api.?key.*(missing|not|undefined|required|resolve|provided)|没有.*密钥|未.*(密钥|凭据)|缺少.*(密钥|凭据)|MINIMAX_API_KEY/i.test(text)?'missing-credential':
          /401|403|unauth|denied|invalid api key/i.test(text)?'not-authorized':
          /network|timed? ?out|abort|connect|fetch failed/i.test(text)?'connection':'provider';
      };
      try{
        for(let i=0;i<6&&!result.listed;i++){
          result.listed=await llm.isModelInCatalog(provider,model);
          if(!result.listed)await new Promise(ok=>setTimeout(ok,1500));
        }
        if(!result.listed)return;
        const content=[{type:'text',text:'仅输出数字 719。'}];
        const messages=[{id:randomUUID(),role:'user',source:{kind:'user'},content}];
        let text='';
        for await(const p of llm.stream({provider,model,messages,tools:[],signal:AbortSignal.timeout(30000),maxTokens:200})){
          if(p.type==='block-end'&&p.block.type==='text')text+=p.block.text;
          if(p.type==='finish'){
            result.verified=p.reason.kind==='stop'&&text.trim()==='719';
            if(p.reason.failure)failure(p.reason.failure);
          }
        }
      }catch(e){failure(e)}
      finally{writeFileSync('probe.json',JSON.stringify(result))}
    }
    const timer=setTimeout(probe,3000);
    c.on('dispose',()=>clearTimeout(timer));
  });
}
export default {name,apply};

