import {journalAccess} from './diary-feed.mjs';
import {safeError} from './safe.mjs';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {requireOk} from './db.mjs';
import {maintenance} from './maintenance.mjs';
import {api} from './api.mjs';
import {ConfigConflict} from './options.mjs';

// 仅经本机路由核验的单次调用可以执行审核，不采信消息体中的身份声明。
const requests=new WeakSet();
export const isWorkbench=ctx=>requests.has(ctx);
const reads=['providers','soul','soul-versions','persona','spaces','archived','unit'];
const hosts=['127.0.0.1','localhost','[::1]'];
const root='/hui-memory/';
const json=(res,data,status=200)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
};
function local(req){
  const {host,origin}=req.headers;
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&
    hosts.includes(new URL('http://'+host).hostname)&&(!origin||origin==='http://'+host);
}
export function routes(owner,{simulation=false,token='',space='default',embedded=true,writable=false,saveMessage,createSession,getActive,getAgent}={}){
  const handler=async(req,res)=>{
    const signal=new AbortController();res.on('close',()=>{if(!res.writableEnded)signal.abort()});
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(!local(req))return json(res,{error:'仅限本机同源'},403);
      if(req.method==='GET'&&['/hui-memory/panel','/hui-memory/client.js'].includes(path)){
        const js=path.endsWith('js');
        res.writeHead(200,{'Content-Type':(js?'text/javascript':'text/html')+'; charset=utf-8','Cache-Control':'no-store',
          'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'"});
        return res.end(readFileSync(new URL(js?'./client.js':'./panel.html',import.meta.url)));
      }
      const route=path.slice(root.length);
      if(req.method==='GET'&&route==='icon.svg'){
        res.writeHead(200,{'Content-Type':'image/svg+xml'});
        return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#10172c"/><path fill="#93dffc" d="M16 2Q17 15 30 16Q17 17 16 30Q15 17 2 16Q15 15 16 2"/></svg>');
      }
      const reading=req.method==='GET'&&reads.includes(route);
      if(!reading&&(req.method!=='POST'||!/^application\/json\b/i.test(req.headers['content-type']||'')))return json(res,{error:'仅接受 JSON POST'},405);
      if(token&&req.headers['x-hui-review']!==token)return json(res,{error:'审核台会话已过期，请从终端重新打开'},403);
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;requireOk(size<=16*1024*1024,'请求过大');chunks.push(chunk)}
      const body=reading?Object.fromEntries(new URL(req.url,'http://localhost').searchParams):JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const op=route==='evo'?body.op:route;
      const fleet=owner.libs?owner:null;
      const resolveActive=reqSid=>{
        if(!fleet)return {epoch:null,bound:false,sessionId:typeof reqSid==='string'&&reqSid?reqSid:null,library:'local',space,source:'single'};
        fleet.check();
        if(typeof reqSid==='string'&&reqSid){
          const hit=fleet.resolve(reqSid);
          return hit?{epoch:fleet.epoch,bound:true,...hit,source:'host'}:{epoch:fleet.epoch,bound:false,sessionId:reqSid,library:null,space:null,source:'host'};
        }
        const cur=getActive?.();
        if(cur?.sessionId){
          const hit=fleet.resolve(cur.sessionId);
          if(hit)return {epoch:fleet.epoch,bound:true,...hit,seq:cur.seq||0,at:cur.at||0,source:'runtime'};
        }
        return {epoch:fleet.epoch,bound:false,sessionId:null,library:null,space:null,source:'runtime'};
      };
      if(op==='libraries'){
        const active=resolveActive(body.sessionId??body.args?.sessionId);
        return json(res,fleet?{...fleet.list(),create:!!createSession,maintain:!!token&&fleet.multi,active}:{entries:[{id:'local',name:'本地库',space}],active});
      }
      if(op==='active-session')return json(res,resolveActive(body.sessionId??body.args?.sessionId));
      if(route==='doc-from-message'){
        requireOk(saveMessage,'仅支持已绑定的宿主会话');
        return json(res,saveMessage(body));
      }
      if(fleet?.multi)requireOk(body.epoch===fleet.epoch,'请重新选择当前库');
      const sessionId=body.sessionId??body.args?.sessionId;
      const privileged=!!token||writable;
      const lib=fleet?fleet.select(body.library,body.epoch):owner;
      if(sessionId)fleet?.verify(lib.key,sessionId);
      if(op==='maintain'){
        requireOk(!!token&&privileged&&!sessionId&&fleet?.multi,'请从独立审核台维护物理库');
        return json(res,maintenance(fleet,body.args));
      }
      if(op==='start-session'){
        requireOk(createSession&&local(req),'仅支持本机工作台创建会话');
        return json(res,await createSession(lib));
      }
      if(!privileged&&op==='doc-add')return json(res,{error:'粘贴资料需要独立审核台授权'},403);
      if(!reading&&['soul','persona','soul-versions'].includes(route))throw Error('人格更改请提交审核方案');
      const boundSpace=fleet?.multi&&sessionId?lib.entry.space:null;
      const context={simulation,space:lib.entry?.space||space,boundSpace,sessionId,getAgent,embedded:embedded&&!!body.embedded,operator:privileged,signal:signal.signal};
      if(privileged)requests.add(context);
      let data;
      try{data=await api(lib,op,route==='evo'?body.args:body,context)}
      finally{requests.delete(context)}
      fleet?.check();
      if(sessionId)fleet?.verify(lib.key,sessionId);
      if(!res.destroyed)json(res,data);
    }catch(e){
      if(!res.destroyed&&e instanceof ConfigConflict)return json(res,{error:safeError(e),latest:e.latest},409);
      if(!res.destroyed)json(res,{error:e.code==='ERR_SQLITE_ERROR'?'存储操作失败，请检查记录与空间状态':safeError(e)},400);
    }
  };
  return ['evo','doc-add','doc-from-message','panel','client.js','icon.svg',...reads,'provider-save','provider-delete','provider-test'].map(name=>({kind:'exact',path:root+name,handler}));
}
export async function serve(owner,port=0,simulation=false){
  const token=randomBytes(32).toString('hex');
  const table=routes(owner,{token,embedded:false,simulation});
  const journal=journalAccess(owner);
  const server=createServer(async(req,res)=>{
    if(req.url===root+'diary-feed'){
      try{
        if(!local(req)||req.method!=='POST'||!/^application\/json\b/i.test(req.headers['content-type']||'')||
           !journal.accept(req.headers['x-hui-journal']))return json(res,{error:'日记授权无效'},403);
        const data=[];let bytes=0;
        for await(const c of req){bytes+=c.length;requireOk(bytes<=2048,'游标过长');data.push(c)}
        const body=JSON.parse(Buffer.concat(data).toString('utf8'));
        return json(res,journal.read(req.headers['x-hui-journal'],body));
      }catch{return json(res,{error:'请核对日记授权或游标'},400)}
    }
    const route=table.find(r=>r.path===req.url.split('?')[0]);
    if(!route)return json(res,{error:'未知入口'},404);
    return route.handler(req,res);
  });
  await new Promise((ok,fail)=>server.on('error',fail).listen(port,'127.0.0.1',ok));
  const origin='http://127.0.0.1:'+server.address().port;
  server.on('close',journal.close);
  return {origin,token,grantDiary:journal.grant,url:origin+root+'panel#'+token,server};
}
