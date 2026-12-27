import {Library,requireOk} from '../../lib/evo/db.mjs';
import {queryGraph} from '../../lib/evo/background.mjs';
import {existsSync} from 'node:fs';

const home=process.argv[2],size=Number(process.argv[3]||12000);
requireOk([12000,20000].includes(size),'选用 12000 或 20000');
requireOk(home&&!existsSync(home),'星图实验只接受新目录');
const lib=new Library(home),s=lib.space();
const themes=['记忆衰减','中文表达','代码学习','工作项目','生活咖啡','阅读笔记','下周计划','情绪开心','妈妈家人','河岸风景'];
const id=i=>'n'+String(i).padStart(5,'0');
const log=o=>console.log(JSON.stringify(o));
try{
  const begin=performance.now();
  for(let k=0;k<size;k+=400)s.atomic(()=>{
    for(let i=k+1;i<=k+400;i++){
      const claim=themes[i%10]+' '+id(i);
      s.add({id:id(i),kind:'fact',claim,body:claim+' 合成样本',strength:.2+(i%80)/100});
      if(i>1)s.link(id(i-1),id(i),'related',.6);
      if(i>11)s.link(id(i-11),id(i),'cooccur',.38);
    }
  });
  log({build:performance.now()-begin,n:size});
  for(const n of [1000,2000,3000,5000,10000,20000]){
    const start=performance.now();
    const result=await queryGraph(s,{limit:n},n<=3000);
    requireOk(result.nodes.length===Math.min(n,size),'节点数不符');
    log({limit:n,n:result.nodes.length,ms:performance.now()-start,refresh:result.refresh});
  }
  const x=s.item(id(785));
  const start=performance.now();
  s.update(x.id,x.version,{claim:'星图更新样本'},'review');
  const change=await queryGraph(s,{limit:1000,q:'星图更新样本'},true);
  requireOk(change.nodes[0]?.id===x.id&&change.refresh.items===1,'增量投影失败');
  log({deltaMs:performance.now()-start,refresh:change.refresh,peak:process.resourceUsage().maxRSS/1024});
  const mark=performance.now();
  s.update(x.id,x.version+1,{strength:.43},'replay');
  const replay=await queryGraph(s,{limit:1000,q:'星图更新样本'},true);
  requireOk(replay.nodes[0]?.strength===.43&&replay.refresh.reused,'元数据增量失败');
  log({replayMs:performance.now()-mark,refresh:replay.refresh});
}finally{lib.close()}

