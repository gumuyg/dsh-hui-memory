import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,symlinkSync,linkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {safeError,straight} from '../../lib/evo/safe.mjs';
import {initialize,Fleet} from '../../lib/evo/fleet.mjs';
test('检查失败时丢弃异常对象、密钥与连接地址',()=>{
 for(const err of [new Error('错误 Bearer synthetic-sentinel'),new Error('sk-'+'x'.repeat(35)),new Error('{"token":"sentinel"}'),{get message(){throw Error('sentinel')}}]){
   assert.doesNotMatch(safeError(err),/sentinel|Bearer|xxx/);
 }
 assert.equal(safeError(new Error('请重新选择当前库')),'请重新选择当前库');
});
test('维护前拒绝上级路径重定向和同文件硬链接',()=>{
 const root=mkdtempSync(join(tmpdir(),'straight-')),folder=join(root,'real'),alias=join(root,'alias');
 mkdirSync(folder);symlinkSync(folder,alias,'junction');
 assert.throws(()=>initialize(join(alias,'new'),[{id:'test',name:'库',workspace:folder}]),/重定向/);
 writeFileSync(join(root,'data'),'x');linkSync(join(root,'data'),join(root,'other'));
 assert.throws(()=>straight(join(root,'other')),/重定向/);
 initialize(join(folder,'pair'),[{id:'test',name:'库',workspace:root}]);
 assert.throws(()=>new Fleet(join(alias,'pair')),/重定向/);
});

