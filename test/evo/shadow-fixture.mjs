import assert from 'node:assert/strict';
import {record,progress} from '../../lib/evo/growth.mjs';

// 纯数值旧夹具另给五个影子样本。真实交付链的对照见 outcomes-r2 和 practice-r。
export function observeShadow(s){
  const job=progress(s).jobs.find(j=>j.state==='shadow');
  assert.ok(job);
  for(let i=0;i<5;i++){
    const source=s.get('reports').filter(r=>!r.skill&&r.label>0)[0];
    const rows=source.rows,options=rows.map((_,k)=>'shadow-'+i+'-'+k);
    const task='shadow-'+job.id+'-'+i;
    const experiment={options,rows,ms:10,tokens:10,skill:job.id,version:job.version,stage:'shadow'};
    s.event('injection','delivery',null,{shown:options.map(id=>({id,version:1})),experiment},task,'send:'+task);
    record(s,{task,success:false,vote:-1,correct:options[source.label]});
  }
}
