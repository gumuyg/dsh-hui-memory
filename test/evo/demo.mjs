import {resolve} from 'node:path';
import {Fleet} from '../../lib/evo/fleet.mjs';
import {discover} from '../../lib/evo/growth.mjs';
import {ingest} from '../../lib/evo/docs.mjs';
import {requireOk} from '../../lib/evo/db.mjs';
const root=resolve(process.argv[2]),fleet=new Fleet(root);
try{
  const p=fleet.select('project').space();
  requireOk(!p.one('SELECT 1 FROM items'),'仅限空白示例库');
  const names=['海岛旅行','阅读笔记','阅读心得','技术方案','河岸风景','代码测试','生活咖啡','下周计划','工作项目','记忆衰减'];
  p.atomic(()=>{
    for(let i=0;i<640;i++){
      const claim=names[i%10]+' · '+(1+(i/10|0));
      p.add({id:'travel-'+i,kind:i%3?'experience':'fact',claim,body:claim+'。项目演示记录，供分区和连接测试使用。'});
      if(i>=10)p.link('travel-'+(i-10),'travel-'+i,'共现',.72);
      if(i>=100&&i%3===0)p.link('travel-'+(i-100),'travel-'+i,'关联',.89);
      if(i%37===0&&i)p.link('travel-'+(i-1),'travel-'+i,'共现',.18);
    }
    ingest(p,{title:'海风观测手册',source:'sample',body:'青岚观测站的记录周期是每两小时一次。测点是海岸西北角的灯塔。'});
    p.add({kind:'lesson',claim:'素材附件',body:'const DEMO_PRIVATE = {"test":"123"}; function hidden(){}'});
  });
  discover(p,'verify');
  fleet.select('role').space().add({kind:'fact',claim:'云雀',body:'云雀是独立测试组的代号。'});
}finally{fleet.close()}
