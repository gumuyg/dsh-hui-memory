import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const requireOk=(v,reason)=>{if(!v)throw Error(reason)};
// 只证明确切的最低 Node 版本约束，不臆断复合 semver 或宿主插件兼容性。
export function compatibility(pkg){
  const engine=String(pkg.engines?.node||'').slice(0,80);
  const m=/^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(engine);
  const version=process.versions.node.split('.').map(Number);
  const diff=m&&version.map((n,i)=>n-Number(m[i+1]||0)).find(n=>n!==0);
  const compatible=m&&!pkg.dsh?(diff??0)>=0:null;
  return {engine,compatible,executable:false,isolation:'未接入已验收的系统沙箱，阻断代码执行'};
}
export function staticCheck(archive,name,version){
  // 只解析内存中的普通文件，禁止落地、解包到目录、执行入口或安装依赖。
  const tar=gunzipSync(archive,{maxOutputLength:24*1024*1024});
  const files=new Set(),risk=new Set();let pkg,readme;
  for(let i=0;i+512<=tar.length;){
    const head=tar.subarray(i,i+512);if(head.every(v=>v===0))break;
    const path=head.toString('utf8',0,100).split('\0')[0],size=parseInt(head.toString('ascii',124,136),8);
    requireOk(/^package\/[^\\:]+$/u.test(path)&&!path.split('/').includes('..')&&!files.has(path)&&
      [0,48].includes(head[156])&&Number.isSafeInteger(size)&&size>=0&&i+512+size<=tar.length&&files.size<5000,'包结构无法安全核验');
    files.add(path);i+=512;
    const text=tar.toString('utf8',i,i+size);i+=Math.ceil(size/512)*512;
    if(/^package\/readme\.md$/i.test(path))readme={
      path,digest:createHash('sha256').update(text).digest('hex'),
      sections:[...text.slice(0,65536).matchAll(/^#{1,3}\s+([\p{L}\p{N} .&\-]{2,72})$/gmu)].slice(0,6).map(m=>m[1].trim())
    };
    if(path==='package/package.json')pkg=JSON.parse(text);
    if(/\.(?:node|exe|dll|wasm|ps1|bat)$/iu.test(path))risk.add('原生组件');
    if(/\.[cm]?[jt]s$/iu.test(path)&&/child_process|node:fs|fetch\s*\(|eval\s*\(|new Function|process\.env|node:(net|http)/u.test(text))risk.add('需审核系统调用');
  }
  requireOk(pkg?.name===name&&pkg.version===version&&['MIT','ISC','Apache-2.0','BSD-3-Clause'].includes(pkg.license),'身份、版本或许可不符');
  const dependencies=Object.keys({...pkg.dependencies,...pkg.optionalDependencies,...pkg.peerDependencies}).length;
  if(dependencies)risk.add('依赖未逐项验证');
  if(['install','preinstall','postinstall'].some(k=>pkg.scripts?.[k]))risk.add('安装脚本');
  const runtime=compatibility(pkg);
  if(!runtime.compatible)risk.add(runtime.compatible===false?'宿主版本不满足':'宿主兼容性待核');
  return {runtime,readme,files:files.size,license:pkg.license,dependencies,risks:[...risk],decision:risk.size?'拒绝执行':'仅供审核',executed:false};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {permission,stdin,stdout,argv}=process;
  requireOk(permission&&!['fs.write','child','worker','addons'].some(key=>permission.has(key)),'权限未收紧');
  const chunks=[];let size=0;
  for await(const c of stdin){size+=c.length;requireOk(size<=3145728,'下载超出限额');chunks.push(c)}
  stdout.write(JSON.stringify(staticCheck(Buffer.concat(chunks),argv[2],argv[3])));
}
