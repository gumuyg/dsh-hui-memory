async page=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const metrics=[];
 for(const size of [1000,3000,5000,10000]){
   const start=Date.now();
   await page.goto(new URL('/hui-memory/panel?page=atlas&view='+encodeURIComponent(JSON.stringify({limit:size})),page.url()).href);
   try{await page.locator('#sky[data-ready]').waitFor({state:'attached',timeout:60000})}
   catch(e){return {metrics,errors,error:(await page.locator('body').ariaSnapshot()).slice(-330)}}
   await page.locator('#sky').scrollIntoViewIfNeeded();
   const startup=Date.now()-start;
   const state=await page.locator('#sky').evaluate(async el=>{
     const canvas=el.querySelector('canvas');
     const gl=canvas&&canvas.getContext('webgl2');
     if(!gl)return {error:el.innerText.slice(0,260)};
     const renderer=gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
     const frames=[];
     let start=performance.now(),t=start;const initial=canvas.huiFrames;
     for(let i=0;i<48;i++){const next=await new Promise(requestAnimationFrame);frames.push(next-t);t=next}
     frames.sort((a,b)=>a-b);
     return {renderer,label:el.querySelector('.mapinfo').textContent,frames:frames.length,fps:1000*(canvas.huiFrames-initial)/(t-start),raf:48000/(t-start),p95:frames[45],heap:performance.memory?.usedJSHeapSize/1048576,glError:gl.getError()};
   });
   metrics.push({size,startup,...state});
   await page.screenshot({path:'gl-'+size+'.png'});
   if(state.error||errors.length)break;
 }
 return {metrics,errors};
}
