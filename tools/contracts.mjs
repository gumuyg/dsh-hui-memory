// 预编译校验器。运行时不需要安装 Ajv，也不动态编译输入。
import Ajv from 'ajv';
import standalone from 'ajv/dist/standalone/index.js';
import { buildSync } from 'esbuild';
import { memorySchema,eventSchema,inputSchema } from '../lib/evo/schema.mjs';
const ajv = new Ajv({code:{source:true,esm:true},strict:true});
for(const [k,s] of Object.entries({memory:memorySchema,event:eventSchema,input:inputSchema})) ajv.addSchema(s,k);
buildSync({stdin:{contents:standalone(ajv,{memory:'memory',event:'event',input:'input'}),resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',outfile:'lib/evo/validate.mjs',legalComments:'inline'});
