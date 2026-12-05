const assert=require('node:assert/strict');
const {join}=require('node:path');

// The same read-only checks run on an isolated journey and the retained acceptance orders.
async function exercisePortal(page,{count,otherBuyers={},screenshots}){
  const portal=page.locator('#channel-panel'),summary=portal.locator('[data-portal-overview]'),detail=portal.locator('[data-portal-detail]');
  const period=portal.locator('[name=period]'),child=portal.locator('[name=child]');
  const card=v=>portal.locator('.metric-grid [data-portal-view="'+v+'"]');
  const closeDetail=()=>detail.locator('[data-portal-close]').click();
  const months=['today','week','previous','month'];
  async function widthCheck(locator,width){
    const sizes=await locator.evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth,screen:document.documentElement.clientWidth}));
    assert(sizes.width<=width && sizes.scroll<=sizes.width+1,JSON.stringify(sizes));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Page overflows viewport');
  }
  async function snap(locator,name){
    if(screenshots)await locator.screenshot({path:join(screenshots,name+'.png'),animations:'disabled'});
  }
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:920});
    await period.selectOption('month');await child.fill('');
    const rows=summary.locator('tbody tr');await rows.first().waitFor();
    const children=await rows.evaluateAll(rr=>rr.map(r=>({id:r.querySelector('[data-child]').dataset.child,name:r.querySelectorAll('.portal-cell-value')[0].textContent})));
    assert(children.length>0);
    const activity=name=>name.endsWith(' · channel.child')?[count,6]:otherBuyers[name.split(' · ').at(-1)]||[0,0];
    const totals=children.reduce(([orders,events],c)=>{const [o,e]=activity(c.name);return [orders+o,events+e];},[0,0]);
    assert.equal(await card('overview').locator('strong').innerText(),String(children.length));
    async function openOverview(){
      await card('overview').click();
      assert.equal(await card('overview').getAttribute('aria-pressed'),'true');
      assert(await summary.getByRole('heading',{name:'下级经营明细'}).evaluate(e=>e===document.activeElement));
      assert(await detail.isHidden());
    }
    await openOverview();
    for(const p of months){await period.selectOption(p);await summary.locator('h3').waitFor();}
    await period.selectOption('custom');
    const start=portal.locator('[name=start]'),end=portal.locator('[name=end]'),valid=await start.inputValue();
    await start.fill('2099-01-01');assert.match(await portal.locator('[role=status]').innerText(),/有效/);
    await start.fill(valid);await end.fill(valid);await period.selectOption('month');
    await widthCheck(portal,width);
    await snap(portal,'overview-'+width);
    await card('wallet').click();
    const credit=detail.locator('tbody tr').filter({has:page.getByText('退款退回预存款',{exact:true})}).first();
    await credit.locator('[data-portal-original]').click();
    const returned=page.getByRole('dialog').locator('section').filter({has:page.getByRole('heading',{name:'本单一级预存款'})});
    assert.notEqual(await returned.locator('b').last().innerText(),'$0.00');
    await page.keyboard.press('Escape');await widthCheck(detail,width);
    if(screenshots)await snap(detail,'wallet-'+width);
    await openOverview();
    for(const view of ['orders','ledger']){
      await card(view).click();
      assert.equal(await card(view).getAttribute('aria-pressed'),'true');
      assert.equal(await card('overview').getAttribute('aria-pressed'),'false');
      assert.equal(await detail.locator('tbody tr').count(),totals[view==='orders'?0:1]);
      assert.match(await detail.locator('.portal-report-head').innerText(),/全部直属 B/);
      await widthCheck(detail,width);
      await detail.locator('[data-portal-refresh]').click();
      await portal.getByText('已读取数据库最新数据',{exact:true}).waitFor();
      assert.equal(await detail.locator('tbody tr').count(),totals[view==='orders'?0:1]);
      await snap(detail,view+'-'+width);
      const source=detail.locator('[data-portal-original]').first(),no=await source.textContent();
      await source.click();
      const dialog=page.getByRole('dialog',{name:no});
      await dialog.getByText('原单全部收退款',{exact:true}).waitFor();
      await widthCheck(dialog,width);
      await widthCheck(dialog.locator('#portal-original'),width);
      await page.keyboard.press('Tab');assert(await dialog.locator('#portal-original').evaluate(e=>e===document.activeElement));
      await page.keyboard.press('Shift+Tab');assert(await dialog.getByRole('button',{name:'关闭订单详情'}).evaluate(e=>e===document.activeElement));
      await snap(dialog,'order-'+width);
      if(view==='orders')await page.keyboard.press('Escape');else await dialog.getByRole('button',{name:'关闭订单详情'}).click();
      assert(await source.evaluate(e=>e===document.activeElement));
      await closeDetail();assert(await card(view).evaluate(e=>e===document.activeElement));
      await card(view).click();await openOverview();
    }
    for(const c of children){
      const row=summary.locator('tr').filter({hasText:c.name});
      await row.locator('[data-portal-view="orders"]').click();
      assert.match(await detail.locator('.portal-report-head').innerText(),new RegExp(c.name));
      const [orders,events]=activity(c.name);
      assert.equal(await detail.locator('tbody tr').count(),orders);
      await detail.locator('.portal-switch [data-portal-view="ledger"]').click();
      assert.equal(await detail.locator('tbody tr').count(),events);
      await detail.locator('.portal-switch [data-portal-view="orders"]').click();await closeDetail();
      await row.locator('[data-portal-view="ledger"]').click();
      assert.equal(await detail.locator('tbody tr').count(),events);await closeDetail();
      await row.locator('[data-portal-view="balance"]').click();
      const heading=portal.locator('[data-managed-detail] h3').first();
      await heading.waitFor();
      const login=await portal.locator('.managed-identity bdi').textContent();
      assert.equal(await heading.textContent()+' · '+login,c.name);await widthCheck(portal,width);
      await portal.locator('[data-channel-portal-page="12"]').click();await summary.locator('h3').waitFor();
    }
    await child.fill('二级甲');await card('ledger').click();
    await period.selectOption('previous');assert.equal(await detail.locator('tbody tr').count(),0);
    await period.selectOption('month');assert.equal(await detail.locator('tbody tr').count(),6);
    await child.fill('没有这个客户');assert.equal(await detail.locator('tbody tr').count(),0);
    await openOverview();assert.equal(await rows.count(),0);
    assert.equal(await child.inputValue(),'没有这个客户');
    await child.fill('二级甲');await card('orders').click();await openOverview();
    assert.equal(await rows.count(),1);assert.equal(await child.inputValue(),'二级甲');
    await card('ledger').click();
    for(const [id,heading] of [[8,'创建下级'],[14,'管理下级'],[9,'下级价格总览'],[10,'渠道收益']]){
      await portal.locator('[data-channel-portal-page="'+id+'"]').click();
      await portal.getByRole('heading',{name:heading,exact:true}).first().waitFor();
      await widthCheck(portal,width);
      await portal.locator('[data-channel-portal-page="12"]').click();
      await detail.getByRole('heading',{name:'收退款流水'}).waitFor();
      assert.equal(await child.inputValue(),'二级甲');
      assert.equal(await detail.locator('tbody tr').count(),6);
    }
    await closeDetail();await child.fill('');
  }
  await page.setViewportSize({width:1440,height:920});
  console.log('PASS portal controls at 1440 and 390px: cards, filters, every child, records, dialog, refresh and three linked workspaces');
}
async function testPortalRecovery(page){
  const portal=page.locator('#channel-panel'),detail=portal.locator('[data-portal-detail]');
  await portal.locator('.metric-grid [data-portal-view="ledger"]').click();
  const rows=await detail.locator('tbody tr').allTextContents();
  const refresh=()=>detail.locator('[data-portal-refresh]').click();
  await page.route('**/api/channels',r=>r.fulfill({status:503,json:{error:'验收模拟连接中断'}}),{times:1});
  await refresh();await portal.getByText('验收模拟连接中断',{exact:true}).waitFor();
  assert.deepEqual(await detail.locator('tbody tr').allTextContents(),rows);
  await refresh();await portal.getByText('已读取数据库最新数据',{exact:true}).waitFor();
  await detail.locator('[data-portal-original]').first().click();
  await page.locator('#drawer-backdrop').click({position:{x:5,y:5}});
  assert.equal(await page.getByRole('dialog').count(),0);
  await detail.locator('[data-portal-close]').click();
  await page.route('**/api/channels',async r=>{
    const response=await r.fetch(),data=await response.json();
    data.legacyRetailEntries=[{orderNo:data.sales[0].orderNo,kind:'receipt',amount:100,at:'',reference:'DATE-UNKNOWN'}];
    await r.fulfill({response,json:data});
  },{times:1});
  await portal.locator('[data-portal-overview] [data-portal-refresh]').click();
  await portal.locator('[data-portal-view="undated"]').click();
  assert.equal(await detail.locator('tbody tr').count(),1);
  assert((await detail.innerText()).includes('DATE-UNKNOWN'));
  await detail.locator('[data-portal-original]').click();await page.keyboard.press('Escape');
  await detail.locator('[data-portal-close]').click();
  await portal.locator('[data-portal-overview] [data-portal-refresh]').click();
  await portal.getByText('已读取数据库最新数据',{exact:true}).waitFor();
  assert.equal(await portal.locator('[data-portal-view="undated"]').count(),0);
}
module.exports={exercisePortal,testPortalRecovery};
