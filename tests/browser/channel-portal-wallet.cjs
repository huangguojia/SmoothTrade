const assert=require('node:assert/strict');
const {dollar}=require('./workspace-helpers.cjs');

// Financial expectations come from finance's journal and the pending order's locked purchase cost.
async function verifyPendingHold(page,financeData,no,openingAvailable){
  const portal=page.locator('#channel-panel'),detail=portal.locator('[data-portal-detail]');
  const card=portal.locator('.metric-grid [data-portal-view=wallet]');
  const sale=financeData.walletSales.find(s=>s.orderNo===no),wallet=financeData.wallets.find(w=>w.parentId===sale.parentId);
  assert.deepEqual([sale.child,sale.stage,sale.cost-sale.fees,sale.fees,sale.reserved,sale.charged,sale.received],['二级乙','held',1000,300,1300,0,1500]);
  assert.deepEqual([wallet.available,wallet.frozen,wallet.balance].map(c=>c/100),[openingAvailable+13,13,openingAvailable+26]);
  const entries=financeData.walletEntries.filter(e=>e.parentId===wallet.parentId && ['topup','hold','charge','release','credit'].includes(e.kind));
  const hold=entries.find(e=>e.id===sale.holdId),deposit=entries.find(e=>e.id===hold.fundingSources[0].id);
  assert.equal(hold.amount,1300);assert.equal(deposit.amount,8200);
  assert.deepEqual(hold.fundingSources,[{id:deposit.id,amount:1300}]);
  const business={topup:'充值到账',hold:'下单冻结',charge:'审核扣款',release:'解冻',credit:'退款退回预存款'};
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:960});
    await portal.locator('[name=child]').fill('二级丙');await portal.locator('[name=period]').selectOption('previous');
    await card.click();
    await detail.getByRole('heading',{name:'我的预存款流水'}).waitFor();
    assert.equal(await card.getAttribute('aria-pressed'),'true');
    const rows=detail.locator('tbody tr'),values=row=>row.locator('.portal-cell-value');
    assert.equal(await rows.count(),entries.length);
    const displayed=await rows.evaluateAll(rr=>rr.map(row=>Array.from(row.querySelectorAll('.portal-cell-value'),c=>c.textContent)));
    for(const [i,e] of entries.slice().reverse().entries()){
      const [,kind,amount,,available,frozen,ref]=displayed[i];
      assert.deepEqual([kind,amount,available,frozen],[business[e.kind],dollar(e.amount/100),dollar(e.availableAfter/100),dollar(e.frozenAfter/100)]);
      assert(ref.includes(e.reference||e.id));
    }
    // A top-up can fund several orders; follow the selected allocation to its actual order.
    const depositRow=rows.nth(entries.slice().reverse().findIndex(e=>e.id===deposit.id));
    const topupOrder=depositRow.locator('[data-portal-original="'+no+'"]');
    assert.equal(await topupOrder.count(),1);
    await topupOrder.click();await page.getByRole('dialog',{name:no}).waitFor();await page.keyboard.press('Escape');
    await detail.locator('[data-wallet-scope=held]').click();
    assert.equal(await rows.count(),1);
    await detail.locator('[data-portal-refresh]').click();await portal.getByText('已读取数据库最新数据',{exact:true}).waitFor();
    assert.equal(await detail.locator('[data-wallet-scope=held]').getAttribute('aria-pressed'),'true');
    const cells=await values(rows.first()).allTextContents();
    assert.deepEqual(cells.slice(1,6),['下单冻结','$13.00',no+'二级乙',dollar(openingAvailable+46),'$13.00']);
    assert(cells[6].includes(deposit.reference));assert(cells[6].includes(hold.id));
    const original=rows.locator('[data-portal-original="'+no+'"]');await original.click();
    const dialog=page.getByRole('dialog',{name:no});
    assert((await dialog.innerText()).includes('待运营审核'));
    assert((await dialog.innerText()).includes('CH-B'));
    const amounts=dialog.locator('section').filter({has:page.getByRole('heading',{name:'本单一级预存款'})});
    assert.deepEqual(await amounts.locator('b').allTextContents(),['$10.00','$3.00','$13.00','$0.00','$0.00']);
    assert.deepEqual(await dialog.locator('section').filter({has:page.getByRole('heading',{name:'原单全部收退款'})}).locator('b').allTextContents(),['$15.00','$0.00','$15.00']);
    await page.keyboard.press('Escape');assert(await original.evaluate(el=>el===document.activeElement));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await detail.locator('[data-portal-close]').click();
    assert.equal(await portal.locator('[name=child]').inputValue(),'二级丙');
    assert.equal(await portal.locator('[name=period]').inputValue(),'previous');
    await portal.locator('[name=child]').fill('');await portal.locator('[name=period]').selectOption('month');
  }
  console.log('PASS platform journal, recharge allocations and current $13 hold on',no,'at 1440/390px; finance and order balances match');
}
module.exports={verifyPendingHold};
