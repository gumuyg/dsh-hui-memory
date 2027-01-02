// 只在用户打开独立开关并手动运行后维持后台。退出终端即停。
import {resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Fleet} from '../lib/evo/fleet.mjs';
import {scheduleSlice} from '../lib/evo/operations.mjs';
import {idleGate,maintain} from '../lib/evo/idle.mjs';
import {budget} from '../lib/evo/growth.mjs';
import {requireOk,now} from '../lib/evo/db.mjs';
requireOk(process.argv[2],'请指定独立候选根目录');
const fleet=new Fleet(resolve(process.argv[2])),gate=idleGate(),stop=new AbortController();
const spaces=[...fleet.libs.values()].map(lib=>lib.space(lib.entry.space));
for(const s of spaces)s.gate=gate;
const close=()=>{gate.close();stop.abort()};
process.once('SIGINT',close);process.once('SIGTERM',close);
try{
  while(!stop.signal.aborted){
    const allowed=spaces.filter(s=>s.get('independent')&&!s.get('paused')&&budget(s).enabled);
    if(!allowed.length)break;
    for(const s of allowed){
      if(now()-s.get('desktopAt',0)<60){gate.touch();continue}
      const result=await scheduleSlice(s,{independent:true},()=>stop.signal.aborted||now()-s.get('desktopAt',0)<60);
      if(!['paused','off'].includes(result.state)&&gate.ready()){
        const watch=setInterval(()=>{if(!s.get('independent')||!budget(s).enabled||s.get('paused')||now()-s.get('desktopAt',0)<60)gate.interrupt();gate.check()},1000);
        try{await maintain(s)}finally{clearInterval(watch)}
      }
    }
    await sleep(15000,null,{signal:stop.signal}).catch(()=>{});
  }
}finally{fleet.close()}
