const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {go,readRow,dollar}=require('./workspace-helpers.cjs');

function accountSnapshot(data,no){
  const sale=data.walletSales.find(s=>s.orderNo===no);
  assert.equal(sale?.child,'二级乙');
  const {available,frozen,balance}=data.wallets.find(w=>w.parentId===sale.parentId);
  return {wallet:[available,frozen,balance],sale,entries:data.walletEntries.filter(e=>e.parentId===sale.parentId)};
}

async function openReview(page,no){
  await go(page,'订单管理');
  await page.locator('[data-review-order-open="'+no+'"]').click();
  const routing=page.locator('#review-supplier-routing [data-routing-items]');
  await routing.waitFor();
  assert((await routing.innerText()).includes('CH-B'));
  assert((await page.locator('#drawer-content').innerText()).includes('一级已收 $15.00 · 本单冻结 $13.00'));
}
async function submitReview(page,no){
  const path='/api/orders/'+no+'/actions/review_order';
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname===path),
    page.locator('[data-review-order="'+no+'"][data-decision=approve]').click(),
  ]);
  return response;
}
async function verifyPostedPages(a,finance,no,available,hold,charge){
  const detail=a.locator('[data-portal-detail]');
  await detail.locator('[data-portal-refresh]').click();
  await a.getByText('已读取数据库最新数据',{exact:true}).waitFor();
  await detail.getByText('预存款流水 0 笔',{exact:true}).waitFor();
  assert.deepEqual(await detail.locator('.portal-money-summary b').allTextContents(),[dollar(available),'$0.00',dollar(available)]);
  await detail.locator('[data-wallet-scope=all]').click();
  const panel=title=>finance.locator('section.panel').filter({has:finance.getByRole('heading',{name:title,exact:true})});
  await go(finance,'渠道收益结算');
  const funds=await readRow(panel('一级预存款'),'Demo Distributor');
  assert.deepEqual([funds['可用'],funds['冻结'],funds['账面余额']],[dollar(available),'$0.00',dollar(available)]);
  const sale=await readRow(panel('二级收退款与订单对账'),no);
  assert.deepEqual(['一级已收','本单冻结','平台已扣','平台已退','一级净差价','状态'].map(k=>sale[k]),['$15.00','$0.00','$13.00','$0.00','$2.00','已扣款']);
  for(const [entry,label,financeLabel] of [[hold,'下单冻结','冻结'],[charge,'审核扣款','审核扣款']]){
    const row=detail.locator('tbody tr').filter({has:a.getByRole('button',{name:no,exact:true})})
      .filter({has:a.getByText(label,{exact:true})});
    assert.equal(await row.count(),1);
    const cells=await row.locator('.portal-cell-value').allTextContents();
    assert.equal(cells[2],'$13.00');assert(cells[6].includes(entry.id));
    if(entry===charge){assert(cells[6].includes(hold.id));assert.deepEqual(cells.slice(4,6),[dollar(available),'$0.00']);}
    await row.getByRole('button',{name:no,exact:true}).click();
    const dialog=a.getByRole('dialog',{name:no});
    assert.match(await dialog.innerText(),/已确认/);
    assert.match(await dialog.innerText(),/二级乙/);
    const prepayment=dialog.locator('section').filter({has:a.getByRole('heading',{name:'本单一级预存款'})});
    assert.deepEqual(await prepayment.locator('b').allTextContents(),['$10.00','$3.00','$0.00','$13.00','$0.00']);
    await a.keyboard.press('Escape');
    const journal=panel('预存款与收退款流水');
    const line=journal.locator('tbody tr').filter({has:finance.getByRole('cell',{name:no,exact:true})})
      .filter({has:finance.getByRole('cell',{name:financeLabel,exact:true})});
    assert.equal(await line.count(),1);
    const fields=await line.locator('td').allTextContents();
    assert.deepEqual(fields.slice(4,6),['$13.00',entry.id]);
    if(entry===charge)assert(fields[7].includes(hold.id));
  }
}

async function acceptApproval(origin,password,no,available){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function login(username){
    const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
    assert((await p.request.post(origin+'/api/login',{data:{username,password}})).ok());
    await p.goto(origin);return p;
  }
  try{
    const [ops,stale,a,finance]=await Promise.all(['operations','operations','distributor','finance'].map(login));
    const [financeRead,parentRead]=await Promise.all(['finance','distributor'].map(u=>signIn(origin,u,password)));
    const before=accountSnapshot(await financeRead('channels'),no);
    assert.deepEqual(before.wallet,[available*100,1300,available*100+1300]);
    assert.deepEqual([before.sale.orderStatus,before.sale.stage,before.sale.reserved,before.sale.charged,before.sale.received],['待运营审核','held',1300,0,1500]);
    const hold=before.entries.find(e=>e.id===before.sale.holdId);
    assert.deepEqual([hold.kind,hold.amount,hold.orderNo],['hold',1300,no]);
    await go(a,'My Portal');await a.locator('.metric-grid [data-portal-view=wallet]').click();
    const detail=a.locator('[data-portal-detail]');
    await detail.locator('[data-wallet-scope=held]').click();
    assert.deepEqual(await detail.locator('[data-portal-original]').allTextContents(),[no]);
    assert.deepEqual(await detail.locator('.portal-money-summary b').allTextContents(),[dollar(available),'$13.00',dollar(available+13)]);

    // Both operators load an actionable form before the first approval is posted.
    await Promise.all([openReview(ops,no),openReview(stale,no)]);
    const first=await submitReview(ops,no);
    assert.equal(first.status(),200);
    const posted=accountSnapshot(await financeRead('channels'),no);
    assert.deepEqual(posted.wallet,[available*100,0,available*100]);
    assert.deepEqual([posted.sale.stage,posted.sale.reserved,posted.sale.charged,posted.sale.received,posted.sale.fulfillmentStatus],['charged',0,1300,1500,'待发货']);
    assert.deepEqual(posted.entries.slice(0,-1),before.entries);
    const charge=posted.entries.at(-1);
    assert.deepEqual([charge.kind,charge.orderNo,charge.sourceId,charge.amount,charge.availableAfter,charge.frozenAfter],['charge',no,hold.id,1300,available*100,0]);
    assert.notEqual(charge.id,hold.id);

    const duplicate=await submitReview(stale,no);
    assert.equal(duplicate.status(),409);
    assert.match((await duplicate.json()).error,/不能重新审核/);
    for(const read of [parentRead,financeRead]){
      const final=accountSnapshot(await read('channels'),no);
      assert.deepEqual(final.wallet,posted.wallet);assert.deepEqual(final.entries,posted.entries);
      assert.deepEqual([final.sale.reserved,final.sale.charged,final.sale.received],[0,1300,1500]);
      assert.equal(final.entries.filter(e=>e.orderNo===no && e.kind==='charge').length,1);
    }
    await verifyPostedPages(a,finance,no,available,hold,charge);
    await go(ops,'订单管理');await ops.getByText(no,{exact:true}).first().waitFor();
    assert.equal(await ops.locator('[data-review-order-open="'+no+'"]').count(),0);
    console.log('PASS operations approval and stale-form replay',JSON.stringify({order:no,hold:hold.id,charge:charge.id,before:before.wallet,after:posted.wallet,repeatStatus:duplicate.status()}));
  }finally{await browser.close();}
}
module.exports={acceptApproval};
