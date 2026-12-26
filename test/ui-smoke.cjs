/** Optional DOM smoke test, using the real Workbench bundle and preview HTTP API.
 * Does not exercise GPU/WebGL layout. Install jsdom locally only when needed.
 */
const { JSDOM, VirtualConsole } = require('jsdom');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { once } = require('node:events');
const wait = ms => new Promise(r => setTimeout(r, ms));
const root = resolve(__dirname, '..');
const isolated = mkdtempSync(join(tmpdir(), 'hui-ui-smoke-'));
const child = spawn(process.execPath, [join(root, 'preview/serve.js'), '--port', '0', '--db', join(isolated, 'review.db')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HUI_PREVIEW_CWD: isolated } });
let dom;
let output = '';
child.stdout.on('data', d => { output += d; });
child.stderr.on('data', d => { output += d; });
async function main() {
  let base;
  for (let i=0; i<200; i++) {
    const match = output.match(/\[hui-preview\] (http:\/\/127\.0\.0\.1:\d+)/);
    if (match) { base=match[1]; break; }
    if (child.exitCode !== null) break;
    await wait(50);
  }
  assert.ok(base, `Preview did not start:\n${output}`);
  // API and static resource permissions: no raw package, DB or repository files.
  for (const file of ['/', '/preview/star.html', '/lib/client.js', '/star-static/app.js', '/hui-memory/star', '/star']) assert.equal((await fetch(base+file)).status, 200, file);
  for (const file of ['/.git/config','/package.json','/lib/service.js','/star?space=nonexistent','/hui-memory/star?space=nonexistent']) assert.equal((await fetch(base+file)).status, 404, file);
  assert.equal((await fetch(base+'/star',{headers:{origin:'http://127.0.0.1:1'}})).status,403);
  console.log('PASS preview routes, static/resource isolation and cross-origin denial');
  const errors=[];
  const vc=new VirtualConsole();
  vc.on('jsdomError', e=>{ if(!/canvas|CSS stylesheet|not implemented/i.test(e.message)) errors.push(e.message); });
  vc.on('error', (...e)=>{ if(!/WebGL|scene/.test(String(e[0]))) errors.push(e.join(' ')); });
  dom=await JSDOM.fromURL(base+'/?tab=memory',{runScripts:'dangerously',resources:'usable',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
    w.fetch=(url,opts)=>fetch(new URL(url,w.location.href),opts);
    w.TextEncoder=TextEncoder; w.TextDecoder=TextDecoder;
    w.matchMedia=()=>({matches:true,addListener(){},removeListener(){}});
    w.ResizeObserver=class {observe(){} disconnect(){}};
  }});
  const w=dom.window, doc=w.document;
  for(let i=0;i<100 && (!w.__huiWb || !w.__huiWb.state.status);i++) await wait(50);
  const wb=w.__huiWb;
  assert.ok(wb?.state.status,'workbench mounted and status loaded');
  for(const tab of ['graph','memory','links','replay','spaces','soul','docs','reflect','provider']){
    const nav=doc.querySelector('[data-tab="'+tab+'"]'); assert.ok(nav,tab+' nav exists'); nav.click(); await wait(50);
    assert.equal(wb.state.tab,tab); assert.ok(doc.querySelector('.hui-main'),tab+' page render');
    assert.equal(doc.body.textContent.includes('界面渲染失败'),false,tab+' no fatal error');
    if (tab === 'replay') {
      for (const name of ['批次账本', '归档清单']) assert.ok(doc.querySelector('.hui-main').textContent.includes(name), name);
    }
    console.log('PASS',tab);
  }
  wb.setTab('memory');
  const orig=wb.api;
  wb.api=async path=>{
    if(path.includes('/unit?')){await wait(path.includes('old')?80:10);return {ok:true,unit:{id:path.includes('old')?'old':'new',claim:'fake',strength:0.2,status:'live',emotion:0}}}
    return orig(path);
  };
  wb.select('old','detail'); wb.select('new','detail'); await wait(150);
  assert.equal(wb.state.detail.id,'new'); assert.equal(wb.state.tab,'memory'); console.log('PASS latest detail wins and stays memory');
  wb.api=orig;
  assert.equal(errors.length,0,errors.join('\n'));
}
main().catch(e=>{console.error(e); process.exitCode=1;}).finally(async()=>{
  dom?.window.close();
  if (child.exitCode === null) { const stopped=once(child,'exit'); child.kill('SIGINT'); await stopped; }
  rmSync(isolated,{force:true,recursive:true});
});
