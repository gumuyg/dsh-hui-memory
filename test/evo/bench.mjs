import {Library,now,requireOk} from '../../lib/evo/db.mjs';
import {graph} from '../../lib/evo/atlas.mjs';
import {rank,inject} from '../../lib/evo/recall.mjs';
import {preview,replay} from '../../lib/evo/replay.mjs';
import {existsSync} from 'node:fs';
const home=process.argv[2],ms=()=>performance.now(),ram=()=>Math.round(process.memoryUsage().rss/1048576);
requireOk(home&&!existsSync(home),'仅在新目录内构建合成数据');
const started=ms(),lib=new Library(home),s=lib.space();
const labels=['记忆衰减','中文表达','代码函数','工作项目','生活咖啡','阅读笔记','下周计划','情绪开心','妈妈家人','河岸风景'];
const fixture=i=>'n'+String(i).padStart(5,'0');
console.log(JSON.stringify({startup:ms()-started,rss:ram(),runtime:process.version,sqlite:process.versions.sqlite}));
let count=0;
for(const n of [1000,3000,5000,10000,20000]){
  const begin=ms();
  while(count<n){
    s.atomic(()=>{
      for(let j=0;j<250;j++){
        const i=++count,claim=labels[i%10]+' '+fixture(i);
        s.add({id:fixture(i),kind:i%6?'fact':'experience',claim,body:claim+' 记录于星图实验室',lastSettle:now()-180000,strength:.2+(i%80)/100});
        if(i>1)s.link(fixture(i-1),fixture(i),'related',.6);
        if(i>11)s.link(fixture(i-11),fixture(i),'cooccur',.38);
      }
    });
  }
  const a=ms(),g=graph(s,{limit:n}),b=ms();
  const times=[],tokens=[];
  let precision=0,recall=0,cites=0;
  for(let i=0;i<50;i++){
    const id=fixture(1+Math.floor((n-1)*i/49)),start=ms();
    const hits=rank(s,id).slice(0,5);times.push(ms()-start);
    const ok=Number(hits.some(h=>h.item.id===id));precision+=ok/Math.max(1,hits.length);recall+=ok;
    const out=await inject(s,id,{workspace:'synthetic',session:'demo',task:n+'-'+i});
    tokens.push(out.upperTokens);cites+=Number(out.shown.some(r=>r.id===id&&r.version===s.item(id).version));
  }
  times.sort((a,b)=>a-b);
  const c=ms(),plan=preview(s);replay(s,plan);
  console.log(JSON.stringify({n,buildMs:a-begin,graphMs:b-a,nodes:g.nodes.length,edges:g.edges.length,p50:times[24],p95:times[47],
    recallAt5:recall/50,precisionAt5:precision/50,citation:cites/50,bytesMax:Math.max(...tokens),batch:plan.rows.length,replayMs:ms()-c,rss:ram(),peak:process.resourceUsage().maxRSS/1024}));
}
lib.close();
