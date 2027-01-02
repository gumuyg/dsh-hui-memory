import {api as direct} from '../../lib/evo/api.mjs';
import {serve} from '../../lib/evo/http.mjs';

// 模拟工作台的写测试走真实 HTTP 审核路径，不能伪造审核身份。
export async function api(lib,op,a={},ctx={}){
  if(!ctx.operator||!['approve','manual','review-batch','review-undo','review-grant','review-grant-revoke','evidence-candidate','reject','card-discover','card-dismiss','card-rename','undoCard','distill','undo'].includes(op))return direct(lib,op,a,ctx);
  const {origin,token,server}=await serve(lib);
  try{
    const res=await fetch(origin+'/hui-memory/evo',{method:'POST',headers:{'content-type':'application/json','x-hui-review':token},
      body:JSON.stringify({op,args:a})});
    const body=await res.json();
    if(!res.ok)throw Error(body.error);
    return body;
  }finally{server.close()}
}
