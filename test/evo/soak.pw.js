async page=>{
 const sky=page.locator('#sky[data-ready=webgl]');
 await sky.waitFor({state:'attached',timeout:60000});
 return sky.evaluate(el=>{
   if(window.huiLong)return window.huiLong;
   const canvas=el.querySelector('canvas'),gl=canvas.getContext('webgl2');
   const start=performance.now(),stats=window.huiLong={samples:[],errors:[],initial:Number(el.dataset.count)};
   let frames=canvas.huiFrames,last=start;
   window.addEventListener('error',e=>stats.errors.push(e.message.slice(0,100)));
   const collect=setInterval(()=>{
     const end=performance.now();
     const next=canvas.huiFrames;
     stats.samples.push({seconds:Math.round((end-start)/1000),n:el.isConnected?Number(el.dataset.count):0,visible:!document.hidden,
       fps:(next-frames)*1000/(end-last),heap:performance.memory?.usedJSHeapSize/1048576,error:gl.getError(),lost:gl.isContextLost()});
     last=end;frames=next;
     if(stats.samples.length>=180||!el.isConnected)clearInterval(collect);
   },10000);
   return stats;
 });
}
