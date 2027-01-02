import {readFileSync,writeFileSync} from 'node:fs';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const scene=read('lib/ui/03-scene.js');
const worker=scene.slice(scene.indexOf('function hashSeed'),scene.indexOf('class Scene3D'))+read('lib/evo/layout.js');
const out=`/* 潮汐 · 审核工作台，运行 node tools/build-evo.mjs 重建 */
(()=>{
 const bundle={id:'dsh-hui-memory',factory(require){
 const module={exports:{}};
 let React;try{React=require('react')}catch{}
 const THREE=(()=>{const module={exports:{}},exports=module.exports;
 ${read('vendor/three.min.js')}
 return module.exports})();
 const css=${JSON.stringify(read('lib/evo/style.css'))};
 const layoutCode=${JSON.stringify(worker)};
 ${read('lib/atlas.js').replace(/^export /gm,'')}
 ${read('lib/ui/03-regions.js')}
 ${scene}
 ${read('lib/evo/workbench.js')}
 ${read('lib/evo/outreach-time.mjs').replace(/^export /gm,'')}
 ${read('lib/evo/pages.js')}
 ${read('lib/evo/libraries.js')}
 ${read('lib/evo/journal.js')}
 ${read('lib/evo/dashboard.js')}
 ${read('lib/evo/panels.js')}
 ${read('lib/evo/map.js')}
 return module.exports;
 }};
 if(window.__ModuleLoader__)window.__ModuleLoader__.load(bundle);
 else bundle.factory(()=>null).mount(document.getElementById('hui'),false);
})();`;
writeFileSync(new URL('../lib/evo/client.js',import.meta.url),out);
