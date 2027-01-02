import {lstatSync} from 'node:fs';
import {resolve,dirname} from 'node:path';

// 只外显本地中文提示。不展开异常对象、请求体、URL 或第三方服务消息。
export function safeError(err){
  const v=err instanceof Error&&Object.getOwnPropertyDescriptor(err,'message')?.value;
  if(v==='请在此库的 DSH 中用该模型完成一次对话')return v;
  return typeof v==='string'&&/^[\p{Script=Han}，。、！「」（） 0-9]{1,160}$/u.test(v)&&!/\d{6}/.test(v)?v:'操作未完成，请核验授权和输入';
}
export function straight(path){
  const abs=resolve(path);
  if(process.platform==='win32'&&(/^\\\\/.test(abs)||abs.slice(2).includes(':')||/[. ](?:\\|$)/.test(abs)))throw Error('禁止路径重定向');
  for(let p=abs;;p=dirname(p)){
    const stat=lstatSync(p,{throwIfNoEntry:false});
    if(stat&&(stat.isSymbolicLink()||!stat.isDirectory()&&(!stat.isFile()||stat.nlink!==1)))throw Error('禁止路径重定向');
    if(p===dirname(p))return abs;
  }
}
export function safeDB(path){
  const file=straight(path);
  for(const ext of ['-shm','-wal','-journal'])straight(file+ext);
  return file;
}
