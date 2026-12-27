import {issue} from '../lib/evo/fleet.mjs';
import {resolve} from 'node:path';
import {requireOk} from '../lib/evo/db.mjs';
import {importPair,rotate,recover} from '../lib/evo/group.mjs';
const [mode,root,from]=process.argv.slice(2);
requireOk(root&&['pair','switch','rollback','recover','authorize'].includes(mode),'仅限离线副本，支持 pair、switch、rollback、recover');
if(mode==='authorize')console.log(issue(resolve(root)));
else if(mode==='pair')console.log(importPair(resolve(from),resolve(root)));
else console.log(JSON.stringify(mode==='recover'?recover(resolve(root)):rotate(resolve(root),mode)));

