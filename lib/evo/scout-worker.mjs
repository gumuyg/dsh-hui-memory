import {parentPort,workerData} from 'node:worker_threads';
import {Space} from './db.mjs';
import {scanBatch} from './topics.mjs';

// 只读打开一个空间，锁内不执行向量近邻或全文排序。
const s=new Space(workerData.file,workerData.id,{readonly:true});
try{parentPort.postMessage(scanBatch(s,workerData.limit))}finally{s.close()}
