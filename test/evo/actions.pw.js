async page=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 const b=name=>page.getByRole('button',{name,exact:true});
 const input=(name,v)=>page.locator('[name='+name+']').first().fill(v);
 const press=async s=>b(s).first().click({timeout:15000});
 await page.goto(new URL('/hui-memory/panel',page.url()).href);
 await press('记忆库');await press('＋ 记录记忆');await input('claim','审核联调');await input('body','版本一');await press('保存记忆');
 await page.locator('#detail h2').filter({hasText:'审核联调'}).waitFor();
 await page.getByText('操作与审核',{exact:true}).first().click();
 await page.locator('textarea[name=text]').fill('版本二');await press('生成审核方案');
 await press('审核并执行');await b('撤销执行').first().waitFor();
 await press('记忆库');await page.locator('#detail .body').filter({hasText:'版本二'}).waitFor();
 await press('自主进化');await press('撤销执行');await page.getByText('已撤销',{exact:true}).first().waitFor();
 await press('资料');await press('＋ 导入资料');await input('source','lab');await input('title','档案');await input('body','无锡是城市。');await press('核对并导入');
 await page.locator('.record').first().waitFor();await press('记忆库');await press('召回与评价');await input('q','无锡');await press('混合检索');
 await page.locator('#hits .item').first().waitFor();const hits=await page.locator('#hits .item').count();
 await press('大脑');await press('＋ 设定目标');await input('text','审核目标');await press('保存目标');await page.locator('.record').first().waitFor();
 return {approved:true,undone:true,documentHits:hits,goal:await page.locator('.record b').first().innerText(),errors};
}
