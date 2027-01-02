import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Fleet,initialize} from '../../lib/evo/fleet.mjs';
export function pair(t){
  const root=mkdtempSync(join(tmpdir(),'hui-'));
  const entries=['project','role'].map(id=>({id,name:id,workspace:join(root,id)}));
  initialize(root,entries);
  const fleet=new Fleet(root);
  t.after(()=>{fleet.close();rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:120})});
  return {root,fleet,entries,p:fleet.select('project').space(),r:fleet.select('role').space()};
}
