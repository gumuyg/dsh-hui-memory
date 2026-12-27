async page=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 const get=text=>page.getByRole('button',{name:text,exact:true});
 const ready=async()=>{await page.locator('#sky[data-ready=webgl]').waitFor({state:'attached',timeout:45000});await page.locator('#detail h2').first().waitFor({state:'attached',timeout:25000})};
 const frames=async(n=10)=>page.evaluate(async n=>{for(let i=0;i<n;i++)await new Promise(requestAnimationFrame)},n);
 const url=new URL('/hui-memory/panel?page=atlas&view='+encodeURIComponent(JSON.stringify({limit:1000})),page.url()).href;
 await page.goto(url);await ready();await frames(36);
 const sky=page.locator('#sky');await sky.scrollIntoViewIfNeeded();
 const target=async()=>sky.evaluate(el=>{
  const label=[...el.querySelectorAll('.hui-label')].find(e=>e.style.display!=='none'&&!e.classList.contains('hub')&&e.textContent.includes('n0'));
  const box=el.getBoundingClientRect();
  if(!label)return null;
  return {x:box.left+parseFloat(label.style.left),y:box.top+parseFloat(label.style.top)+11,title:label.textContent};
 });
 const pt=await target();if(!pt)return {errors,stage:'no label'};
 const start=await page.locator('#detail h2').first().textContent();
 await page.mouse.move(pt.x,pt.y);await page.mouse.down();await page.mouse.move(pt.x+46,pt.y+32,{steps:5});await page.mouse.up();
 await page.mouse.wheel(0,-120);await page.waitForFunction(()=> {
  const saved=JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('hui.map.2:')))||'{}');
  return saved.positions?.length&&saved.view?.zoom!==1;
 },null,{timeout:8000});
 const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('hui.map.2:')))||'{}'));
 const move=await stored();
 const click=await target();if(click)await page.mouse.click(click.x,click.y);
 await frames(28);
 const clicked=await page.locator('#detail h2').first().textContent();
 const after=await stored();
 await page.reload();await ready();await frames(14);
 const restored=await page.locator('#detail h2').first().textContent();
 const keep=await stored();
 const result={pt:pt.title,moved:move.positions?.length>0,zoom:move.view?.zoom,clicked,start,restored,restoredPosition:JSON.stringify(after.positions)===JSON.stringify(keep.positions)&&!!after.positions?.length,errors};
 await page.getByText('路径查询',{exact:true}).click();
 await page.locator('[name=from]').fill('n09988');await page.locator('[name=to]').fill('n10000');await get('计算路径').click();
 await page.locator('#sky[data-count="3"]').waitFor({state:'attached',timeout:20000}).catch(()=>{});
 result.path=await page.locator('.mapinfo').allTextContents();
 await page.locator('[name=q]').fill('n10000');await get('定位').click();await page.locator('#sky[data-count="1"]').waitFor({state:'attached',timeout:20000});await ready();
 result.search=await page.locator('#detail h2').first().textContent();
 const pages=[];
 for(const name of ['记忆库','回放','大脑','资料','自主进化','连接','记忆空间','设置']){
  await get(name).click();await page.getByRole('heading',{level:1,name,exact:true}).waitFor({timeout:25000});pages.push(name);
 }
 result.pages=pages;
 await page.setViewportSize({width:405,height:850});await get('记忆库').click();await page.locator('.record').first().waitFor();
 await page.screenshot({path:'output/playwright/phone.png'});
 result.overflow=await page.locator('.surface').evaluate(e=>e.scrollWidth-e.clientWidth);
 await page.setViewportSize({width:1520,height:940});return result;
}
