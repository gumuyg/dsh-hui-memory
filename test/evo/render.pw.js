async page=>{
 const metrics=[],errors=[];
 page.on('pageerror',err=>errors.push(err.message.slice(0,100)));
 const values=await page.getByRole('combobox',{name:'节点上限'}).locator('option').allTextContents();
 const host=values.length===3;
 for(const size of host?[1000,2000,3000]:[5000,10000,20000]){
   const started=Date.now();
   await page.getByRole('combobox',{name:'节点上限'}).selectOption(String(size));
   await page.getByRole('button',{name:'定位',exact:true}).click();
   const sky=page.locator('#sky[data-ready=webgl][data-count="'+size+'"]');
   await sky.waitFor({state:'attached',timeout:60000});
   await sky.scrollIntoViewIfNeeded();
   const loaded=Date.now()-started;
   const stats=await sky.evaluate(async el=>{
     const canvas=el.querySelector('canvas'),gl=canvas.getContext('webgl2');
     const renderer=gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
     const start=performance.now(),first=canvas.huiFrames;let now=start;
     const times=[];
     while(now-start<2000||times.length<45){const t=await new Promise(requestAnimationFrame);times.push(t-now);now=t}
     times.sort((a,b)=>a-b);
     return {n:Number(el.dataset.count),renderer,frames:canvas.huiFrames-first,elapsed:now-start,fps:(canvas.huiFrames-first)*1000/(now-start),rafP95:times[Math.ceil(times.length*.95)-1],heap:performance.memory?.usedJSHeapSize/1048576,glError:gl.getError(),description:el.querySelector('.mapinfo').textContent};
   });
   metrics.push({size,loaded,...stats});
   await page.screenshot({path:(host?'dsh-':'chrome-')+size+'.png'});
 }
 return {host,metrics,errors};
}
