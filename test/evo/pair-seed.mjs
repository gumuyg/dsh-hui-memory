import {mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {initialize,Fleet} from '../../lib/evo/fleet.mjs';
import {remember} from '../../lib/evo/memory.mjs';
const dir=resolve(process.argv[2]);
const entries=['project','role'].map(id=>({id,name:id==='role'?'Role':'Project',workspace:join(dir,id)}));
initialize(dir,entries);
const fleet=new Fleet(dir);
for(const {id,workspace} of entries){
  mkdirSync(workspace,{recursive:true});
  remember(fleet.select(id).space(),{kind:'fact',claim:'青岚项目代号',body:'青岚项目的代号是'+(id==='role'?'玄鸟':'白鹭')+'。'},true);
}
fleet.close();
