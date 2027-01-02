import {safeError} from './safe.mjs';
import {parentPort,workerData} from 'node:worker_threads';
import {Space} from './db.mjs';
import {graph} from './atlas.mjs';

const s=new Space(workerData.file,workerData.id,{readonly:true});
parentPort.on('message',({key,args,embedded})=>{
  s.db.exec('BEGIN');
  try{
    const view=graph(s,args,embedded);
    s.db.exec('COMMIT');
    parentPort.postMessage({key,view});
  }catch(e){
    if(s.db.isTransaction)s.db.exec('ROLLBACK');
    parentPort.postMessage({key,error:safeError(e)});
  }
});
