async page=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const q='n19999';
 await page.locator('[name=q]').fill(q);
 await page.getByRole('button',{name:'定位',exact:true}).click();
 await page.locator('#sky[data-ready=webgl][data-count="1"]').waitFor({state:'attached',timeout:25000});
 const previous=await page.locator('#detail h2').first().textContent();
 const popup=page.context().waitForEvent('page',{timeout:12000});
 await page.getByRole('button',{name:'独立视图'}).click();
 const to=await popup;
 try{
   await to.locator('#sky[data-ready=webgl][data-count="1"]').waitFor({state:'attached',timeout:25000});
   const url=new URL(to.url());
   return {library:url.searchParams.get('library')==='role'&&await to.locator('#library').inputValue()==='role',space:url.searchParams.get('space')==='default',search:await to.locator('[name=q]').inputValue()===q,
     selected:previous.includes(q)&&previous===await to.locator('#detail h2').first().textContent(),
     tiers:await to.locator('[name=limit] option').count(),errors};
 }finally{await to.close()}
}

