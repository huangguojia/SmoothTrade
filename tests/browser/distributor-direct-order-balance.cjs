const assert = require('node:assert/strict');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {go} = require('./workspace-helpers.cjs');

const orderNo = 'SO-261201-0024';
const expectedOffsets = [
  ['R10-S1',525], ['R10-S2',650], ['R11-A',400],
  ['R11-B',700], ['R11-C',525], ['R12-D',725],
];

function paidSnapshot() {
  if (!process.env.PF_VERIFY_ORDER_DB) {
    return [12.72,30.53,40.70,18.44].map((distributorPrice,index)=>({
      qty:1, distributorPrice, salePrice:distributorPrice, cod:false, refundBalanceUsed:index?0:35.25,
      refundBalanceSources:index?[]:expectedOffsets.map(([orderNo,cents])=>({orderNo,amount:cents/100})),
      operationFeeSnapshot:index?0:35, logisticsFeeSnapshot:index?0:20, creditDebt:0,
      paymentStatus:'已付款', paymentReview:'approved', paidAmount:122.14, paymentDue:0,
      orderReviewStatus:'已确认', fulfillmentStatus:'待采购', settlementStatus:'非代收',
    }));
  }
  const source = new DatabaseSync(process.env.PF_VERIFY_ORDER_DB, {readOnly:true});
  try {
    const fields=['qty','distributorPrice','salePrice','cod','refundBalanceUsed','operationFeeSnapshot',
      'logisticsFeeSnapshot','creditDebt','paymentStatus','paymentReview','paidAmount','paymentDue',
      'orderReviewStatus','fulfillmentStatus','settlementStatus'];
    const projection=fields.map(k=>"json_extract(payload,'$."+k+"') AS "+k).join(', ');
    return source.prepare("SELECT "+projection+", json_extract(payload,'$.refundBalanceSources') AS sources FROM order_lines WHERE order_no=? ORDER BY source_index").all(orderNo)
      .map(({sources,...r})=>({...r,cod:Boolean(r.cod),refundBalanceSources:JSON.parse(sources || '[]').map(({orderNo,amount})=>({orderNo,amount}))}));
  } finally {source.close();}
}

function seedIsolatedOrder(root, lines) {
  const db = new DatabaseSync(join(root,'db','profitflow.db'));
  try {
    const state=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const distributor=state.customers[0].name;
    state.orders=lines.map((line,index)=>({...line,orderNo, date:'2026-12-01', orderStatus:'已确认',
      distributor, paymentReference:'SAMPLE-PAID', sku:'SAMPLE-'+(index+1), recipientName:'测试收件人'}));
    for (const [sourceNo,cents] of expectedOffsets) {
      state.orders.push({orderNo:sourceNo, distributor, date:'2026-11-25', sku:'SAMPLE',qty:1,salePrice:0,
        distributorPrice:0,cod:true,balanceAppliedOut:cents/100,settlementStatus:'待返款'});
    }
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(state));
  } finally {db.close();}
}

async function expectAmounts(container,due) {
  const text=(await container.innerText()).replace(/\s+/g,' ');
  assert.match(text,/已用历史待返余额\s*[−-]?\s*\$35\.25/);
  assert(text.includes('本单待付') && text.match(/本单待付\s*\$([\d.]+)/)?.[1]===due,text);
  assert.doesNotMatch(text,/负余额/);
}

async function checkOffsetDetails(drawer) {
  const details=drawer.locator('.order-offset-details');
  const summary=details.locator('summary');
  const table=details.getByRole('table');
  assert.equal(await details.getAttribute('open'),null);
  await summary.click();
  const actual=await table.locator('tbody tr').evaluateAll(rows=>rows.map(row=>[...row.cells].map(c=>c.innerText.trim())));
  assert.deepEqual(actual,expectedOffsets.map(([source,cents])=>[source,'$'+(cents/100).toFixed(2),'已抵扣']));
  assert.equal(actual.reduce((sum,[,value])=>sum+Math.round(Number(value.slice(1))*100),0),3525);
  assert.equal(await table.locator('tfoot td').first().innerText(),'$35.25');
  await summary.press('Enter');
  assert.equal(await details.getAttribute('open'),null);
  return actual;
}

async function checkAgainstStatement(page,details) {
  await go(page,'分销商往来账');
  await page.locator('#date-mode').selectOption('all');
  const rows=page.locator('#workspace-content tbody tr').filter({has:page.getByRole('button',{name:orderNo,exact:true})})
    .filter({has:page.getByText('跨单抵扣',{exact:true})});
  await rows.first().waitFor();
  const entries=await rows.evaluateAll(matches=>matches.map(row=>{
    const headings=[...row.closest('table').querySelectorAll('thead th')].map(h=>h.textContent.trim());
    const cell=name=>row.cells[headings.indexOf(name)].innerText.trim();
    return [cell('抵扣来源单'),cell('金额'),cell('状态')];
  }));
  assert.deepEqual(entries,details);
}

async function run(origin,password,root) {
  const paid = paidSnapshot(), head=paid[0];
  assert.equal(paid.length,4);
  assert.deepEqual([head.cod,head.refundBalanceUsed,head.creditDebt,head.paidAmount,head.paymentDue,head.paymentStatus],
    [false,35.25,0,122.14,0,'已付款']);
  const total=paid.reduce((sum,i)=>sum+i.qty*i.distributorPrice+i.operationFeeSnapshot+i.logisticsFeeSnapshot,0);
  assert.equal(Math.round(total*100),15739);
  seedIsolatedOrder(root,paid);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try {
    const page=await browser.newPage({locale:'zh-CN'});
    const auth=await page.request.post(origin+'/api/login',{data:{username:'distributor',password}});
    assert(auth.ok());
    await page.goto(origin);
    for(const status of ['已付款','待付款']){
      if(status==='待付款'){
        seedIsolatedOrder(root,paid.map((line,i)=>({...line,paymentStatus:status,paymentReview:null,paidAmount:0,paymentDue:i?0:122.14})));
      }
      await go(page,'我的订单');
      await page.locator('#date-mode').selectOption('all');
      await page.locator('#dist-order-search').fill(orderNo);
      const row=page.locator('#dist-order-results tbody tr').filter({hasText:orderNo});
      const drawer=page.locator('#action-drawer.show #drawer-content');
      const due=status==='已付款'?'0.00':'122.14';
      await expectAmounts(row,due);
      await row.locator('[data-order-detail]').click();
      await page.locator('#action-drawer.show #drawer-title').filter({hasText:orderNo}).waitFor();
      await expectAmounts(drawer,due);
      const offsets=await checkOffsetDetails(drawer);
      if (status==='已付款') {
        const details=drawer.locator('.order-offset-details');
        await details.locator('summary').click();
        await details.getByRole('button',{name:'R10-S1',exact:true}).click();
        await page.getByRole('heading',{name:'订单明细 · R10-S1',exact:true}).waitFor();
        assert.ok(await drawer.getByRole('button',{name:orderNo,exact:true}).count());
      }
      await page.locator('#close-drawer').click();
      const pay=row.locator('[data-distributor-pay]');
      if(status==='待付款'){
        await pay.click();
        await expectAmounts(drawer,due);
      }else {
        assert.equal(await pay.count(),0);
        await checkAgainstStatement(page,offsets);
        console.log(orderNo+'：六笔来源单号、金额及状态与分销商往来账逐笔一致，合计 $35.25。');
      }
      console.log(orderNo+' '+status+'：已用历史待返余额 $35.25，本单待付 $'+due+'，零负余额已隐藏。');
    }
  } finally {await browser.close();}
}
runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
