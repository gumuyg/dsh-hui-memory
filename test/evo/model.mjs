import {Library} from '../../lib/evo/db.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {rebuild,coverage,model} from '../../lib/evo/vectors.mjs';
import {recall} from '../../lib/evo/recall.mjs';
import {configure,settings} from '../../lib/evo/options.mjs';
const home=mkdtempSync(join(tmpdir(),'hui-model-')),lib=new Library(home),s=lib.space();
const cases=[
 ['去机场的交通工具是地铁。','要赶飞机应该坐什么车'],
 ['小张爱喝不加糖的美式咖啡。','小张偏好哪种饮料'],
 ['数据库每个星期五离线备份。','什么时候保存数据副本'],
 ['红色文件夹存放保险合同。','保单放在哪儿'],
 ['园林开放时间为早晨八点。','上午几点能入园'],
 ['明天计划带猫去宠物医院看病。','猫咪明日行程'],
 ['回放时记忆按指数衰减。','记忆强度如何随时间减少'],
 ['生日礼物是一副无线耳机。','过生日收到什么音频设备']
];
try{
  cases.forEach(([body],i)=>s.add({id:'t'+i,claim:body,body}));
  const choose=async name=>{
    const scores=[];
    for(const [i,[,q]] of cases.entries()){
      const {hits,stats}=await recall(s,q);
      scores.push({i,k:hits.slice(0,3).map(h=>h.item.id),expected:'t'+i,ms:stats.ms,promptTokens:stats.cost,degraded:stats.degraded});
    }
    const irrelevant=await recall(s,'冰川地质勘探');
    const top=scores.filter(r=>r.k[0]===r.expected).length;
    const found=scores.filter(r=>r.k.includes(r.expected)).length;
    console.log(JSON.stringify({name,top1:top/8,recall3:found/8,precision3:scores.reduce((v,r)=>v+Number(r.k.includes(r.expected))/Math.max(1,r.k.length),0)/8,irrelevant:irrelevant.hits.length,scores}));
  };
  await choose('lexical');
  configure(lib,s,{resources:{...settings(s).resources,timeout:165000,queryTimeout:4500,batch:8,keep:20}},true);
  const start=performance.now(),cpu=process.cpuUsage();
  const {done,tokens}=await rebuild(s);
  const service=(await (await fetch(model.endpoint+'/api/ps')).json()).models.find(m=>m.name===model.model);
  console.log(JSON.stringify({count:coverage(s).count,done,tokens,buildMs:performance.now()-start,processCpuMicro:process.cpuUsage(cpu),rss:process.memoryUsage().rss,
    model:service?.name,bytes:service?.size,vram:service?.size_vram,digest:service?.digest}));
  configure(lib,s,{resources:{...settings(s).resources,online:1}},true);
  await choose('hybrid');
}finally{lib.close();rmSync(home,{recursive:true,force:true})}

