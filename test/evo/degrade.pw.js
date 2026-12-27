async page=>{
 const sky=size=>page.locator('#sky[data-ready=webgl][data-count="'+size+'"]');
 const previous=await page.locator('#detail h2').first().textContent();
 const ok=await sky(20000).evaluate(el=>{
   const ext=el.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context');
   if(ext)ext.loseContext();
   return !!ext;
 });
 if(!ok)return {supported:false};
 await sky(10000).waitFor({state:'attached',timeout:45000});
 return {from:20000,to:10000,selected:previous===await page.locator('#detail h2').first().textContent(),info:await page.locator('.mapinfo').first().textContent()};
}

