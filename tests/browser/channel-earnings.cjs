const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {join}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {chromium}=require('playwright');
const {runLocalSite}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,write,dollar}=require('./workspace-helpers.cjs');
const {checkListedOrder,checkReconciliationSummary}=require('./parent-earnings-helpers.cjs');

const filters=p=>p.locator('.earnings-filters');
const results=p=>p.locator('[data-earnings-results]');
const card=(p,key)=>p.locator('[data-earnings-card="'+key+'"]');
const tab=(p,key)=>p.locator('[data-earnings-tab="'+key+'"]');
const orderLink=(p,no)=>results(p).locator('[data-channel-parent-order="'+no+'"]');
async function totals(page,confirmed,reversed,net){
  for(const [key,amount] of Object.entries({confirmed,reversed,net})){
    assert.equal((await card(page,key).locator('strong').innerText()).replace('−','-'),dollar(amount),key);
  }
}

async function checkThreeOrderEarnings(page,{batch,first,second,replacement,jia,yi},data){
  await go(page,'渠道收益');
  const query=filters(page).locator('[name=query]'),child=filters(page).locator('[name=child]');
  await query.fill(batch);
  await totals(page,11.60,3,8.60);
  for(const [no,amounts] of [[first,[0,0,0]],[second,[18,13,5]],[replacement,[18.6,15,3.6]]]){
    const row=results(page).locator('tbody tr').filter({has:page.locator('[data-channel-parent-order="'+no+'"]')});
    const values=await row.locator('.portal-cell-value').allTextContents();
    assert.deepEqual(values.slice(2,5),amounts.map(dollar),no+' 下级净支付、平台净扣、净差价');
  }
  const earned='订单新增收益',deducted='退款扣回的收益';
  const changes=[[first,earned,'+$3.00'],[second,earned,'+$5.00'],[replacement,earned,'+$3.60'],[first,deducted,'−$3.00']];
  for(const [label,kind,expected] of [['本期渠道净收益','net',changes],[earned,'confirmed',changes.slice(0,3)],[deducted,'reversed',changes.slice(3)]]){
    await page.locator('[data-earnings-cards]').getByRole('button',{name:new RegExp('^'+label)}).click();
    const current=page.locator('[name=kind] option:checked');
    assert.equal(await current.getAttribute('value'),kind);
    if(kind!=='net')assert.equal(await current.innerText(),label);
    const rows=await results(page).locator('tbody tr').all();
    const movements=[];
    for(const row of rows){
      const cells=await row.locator('.portal-cell-value').allTextContents();
      movements.push([cells[1],cells[3],cells[4]]);
    }
    assert.deepEqual(movements.sort(),[...expected].sort(),label);
  }
  assert.equal(await results(page).locator('tbody tr').count(),1);
  const credit=data.walletEntries.find(e=>e.orderNo===first && e.kind==='credit');
  const repay=data.walletEntries.find(e=>e.orderNo===first && e.kind==='repay');
  const receipt=data.walletEntries.find(e=>e.id===repay.sourceId);
  await orderLink(page,first).click();
  const detail=page.locator('#portal-original');
  await detail.waitFor();
  await checkReconciliationSummary(detail.locator('[data-earnings-order-detail]'),[0,0,0],[16,16,13,13,3,3]);
  const detailText=await detail.innerText();
  for(const value of ['CH-B','$10.00','$13.00','$16.00',credit.id,credit.sourceId,repay.reference,receipt.reference])
    assert(detailText.includes(value),'原单应包含 '+value);
  const highlighted=detail.locator('.earnings-traced-row [data-earnings-ledger-id]');
  assert.equal(await highlighted.getAttribute('data-earnings-ledger-id'),credit.id);
  for(const id of [credit.sourceId,repay.id,receipt.id]){
    await detail.locator('[data-earnings-related="'+id+'"]').first().click();
    assert.equal(await highlighted.getAttribute('data-earnings-ledger-id'),id);
  }
  await page.locator('#close-drawer').click();
  assert.equal(await query.inputValue(),batch);

  await tab(page,'children').click();
  const childRow=id=>results(page).locator('tbody tr').filter({has:page.locator('[data-earnings-child="'+id+'"]')});
  assert.equal(await results(page).locator('tbody tr').count(),2);
  assert.deepEqual((await results(page).getByRole('columnheader').allTextContents()).slice(1,4),[earned,deducted,'渠道净收益']);
  for(const [link,values] of [[jia,[6.6,3,3.6]],[yi,[5,0,5]]]){
    const cells=await childRow(link.childId).locator('.portal-cell-value').allTextContents();
    assert.deepEqual(cells.slice(1,4),values.map(dollar),link.account);
  }
  await childRow(jia.childId).locator('[data-earnings-child]').click();
  await totals(page,6.60,3,3.60);
  assert.equal(await results(page).locator('tbody tr').count(),2);
  assert.equal(await orderLink(page,second).count(),0);
  await child.fill(yi.account);
  await totals(page,5,0,5);
  assert.equal(await orderLink(page,second).count(),1);
  await filters(page).locator('[data-earnings-more]').click();
  const method=filters(page).locator('[name=method]'),status=filters(page).locator('[name=status]');
  await method.selectOption('direct');await totals(page,0,0,0);
  await method.selectOption('balance');
  await status.selectOption('已扣款');await totals(page,5,0,5);
  await status.selectOption('已取消');await totals(page,0,0,0);
  await status.selectOption('');await method.selectOption('');

  await child.fill('');
  await query.fill(repay.reference);
  await card(page,'reversed').click();
  assert.equal(await results(page).locator('tbody tr').count(),1);
  assert.equal(await orderLink(page,first).count(),1);
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'手机页应可在视口内浏览');
  await orderLink(page,first).click();
  await detail.waitFor();
  assert(await detail.getByText('CH-B',{exact:true}).isVisible());
  await page.locator('#close-drawer').click();
  await page.setViewportSize({width:1440,height:960});
  console.log('PASS 收益概览 11.60 / 3.00 / 8.60，按甲乙汇总，冲回至原单、原扣款及原支付，手机打开原单');
}

// Move only the isolated fixture's original funding dates to the previous month.
// Cancellation, both refund legs and their links are then posted by the normal business APIs.
function previousMonthFunding(root,no,monthStart){
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try{
    const {book}=db.prepare("SELECT json_extract(payload,'$.channelProgram') AS book FROM app_state WHERE id=1").get();
    const channel=JSON.parse(book),sale=channel.sales.find(s=>s.orderNo===no);
    const entries=channel.walletEntries.filter(e=>e.orderNo===no);
    assert.deepEqual(entries.map(e=>e.kind),['hold','receipt','charge']);
    const deposit=channel.walletEntries.find(e=>e.kind==='topup' && e.reference==='CROSS-MONTH-30');
    deposit.at=new Date(monthStart-4*60000).toISOString();
    entries.forEach((e,i)=>{e.at=new Date(monthStart-(3-i)*60000).toISOString();});
    sale.createdAt=entries[0].at;
    db.prepare("UPDATE app_state SET payload=json_set(payload,'$.channelProgram',json(?)),version=version+1 WHERE id=1").run(JSON.stringify(channel));
  }finally{db.close();}
}

async function checkRoundedReversal(page,root,{a,b,admin,ops,finance,post,child,parentId,draft,review,vendors}){
  const vendor=vendors[1],sku='CH-ROUND',category='外部货盘';
  const quote={base:'USD',quote:'CNY',rate:7,source:'验收汇率',updatedAt:new Date().toISOString(),
    fetchedAt:Date.now(),validUntil:Date.now()+86400000};
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try{db.prepare('INSERT OR REPLACE INTO fx_rate_cache(pair,payload) VALUES(?,?)').run('USD/CNY',JSON.stringify(quote));}
  finally{db.close();}
  const request=await vendor.api('suppliers/sku-requests',{kind:'create',sku,name:sku,category,currency:'CNY',supplyPrice:60});
  await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:70.10});
  await admin('suppliers/shipping-rates',{supplierId:vendor.id,origin:'国外发货',shipping:0,currency:'CNY',version:0});
  await post(a,'price',{childId:child.id,scope:'category',key:category,currency:'CNY',add:0.02});
  await post(finance,'topup',{parentId,amount:40,reference:'ROUND-40',voucher:'V-40'});
  await post(a,'child_topup',{childId:child.id,amount:40});
  const {orderNos:[no]}=await b('orders/actions/create',{order:{...draft,referenceNo:'CH-CNY-ROUND',items:[{sku,qty:3}]},
    retailMethod:'balance',requestId:randomUUID()});
  await ops('orders/'+no+'/actions/review_order',{...review,expectedFx:JSON.stringify([quote.source,quote.updatedAt,7,'']),
    assignments:[{sku,supplierId:vendor.id,origin:'国外发货'}]});
  const task=(await vendor.api('supplier-tasks')).tasks.find(t=>t.order_no===no);
  await vendor.api('supplier-tasks/'+task.id+'/action',{action:'ship',version:task.version,carrier:'UPS',trackingNo:'ROUND-'+no});
  await ops('orders/'+no+'/actions/delivery',{});
  // Rounding the two legs separately yields +1 cent reversal on return 1, then -1 on return 2.
  let last='';
  for(const [retail,wholesale] of [[1002,1001],[1001,1002]]){
    await post(b,'refund',{orderNo:no,kind:'goods',sku,qty:1,reason:'每次退一件',expectedLastRefund:last});
    const refund=(await finance('channels')).refunds.filter(r=>r.orderNo===no).at(-1);
    assert.deepEqual([refund.amount,refund.credit,refund.reversal],[retail,wholesale,retail-wholesale]);
    await post(ops,'approve_refund',{id:refund.id});
    last=refund.id;
  }
  await go(page,'渠道收益');await filters(page).locator('[name=query]').fill(no);
  await card(page,'reversed').click();
  const refundRow=results(page).locator('tbody tr').filter({has:page.getByText(last,{exact:true})});
  assert.equal(await refundRow.locator('strong.portal-number').innerText(),'+$0.01');
  console.log('PASS 人民币部分退货第二笔实退 $10.01、平台回补 $10.02，收益流水显示 +$0.01');
}

async function checkCrossMonthAndPending(origin,password,root){
  const fixture=await setup(origin,password);
  const {a,b,ops,finance,parentId,post,child,draft,review}=fixture;
  await post(a,'price',{childId:child.id,scope:'category',key:'外部货盘',currency:'USD',expectedRule:2,rate:30});
  await post(finance,'topup',{parentId,amount:30,reference:'CROSS-MONTH-30',voucher:'V-30'});
  const shanghai=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
  const firstDay=shanghai.format(new Date()).slice(0,7)+'-01';
  const monthStart=Date.parse(firstDay+'T00:00:00+08:00'),previousDay=shanghai.format(monthStart-1);
  const ref='CH-B-跨月逐单付款';
  const {orderNos:[no]}=await b('orders/actions/create',{order:{...draft,date:previousDay,referenceNo:ref,items:[{sku:'CH-B',qty:1}]},
    retailMethod:'direct',requestId:randomUUID()});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
    assert((await p.request.post(origin+'/api/login',{data:{username:'distributor',password}})).ok());
    await p.goto(origin);
    p.setDefaultTimeout(10000);
    const form=action=>p.locator('#action-drawer.show [data-channel-action="'+action+'"]');
    async function record(action,reference){
      const f=form(action);
      assert.equal(Number(await f.locator('[name=amount]').inputValue()),16);
      await f.locator('[name=reference]').fill(reference);
      await f.locator('[name=voucher]').fill('V-'+reference);
      await write(p,f.getByRole('button'),'/channels');
    }
    const work=p.locator('[data-earnings-work-order="'+no+'"]');
    await go(p,'渠道收益');await card(p,'collect').click();await work.click();
    await record('parent_receipt','CROSS-PAY-16');
    await go(p,'渠道收益');await tab(p,'orders').click();
    await filters(p).locator('[name=period]').selectOption('all');
    await checkListedOrder(p,no,[16,0,0],[16,0,0,0,0,0],{timing:/冻结.*审核扣款/});
    await ops('orders/'+no+'/actions/review_order',{...review,assignments:review.assignments.filter(line=>line.sku==='CH-B')});
    await go(p,'渠道收益');await tab(p,'orders').click();
    await checkListedOrder(p,no,[16,13,3]);
    previousMonthFunding(root,no,monthStart);
    await b('orders/'+no+'/actions/request_cancel',{reason:'跨月发货前取消'});
    await ops('orders/'+no+'/actions/decide_cancel',{approved:true,note:'已核实尚未发货'});

    await go(p,'渠道收益');
    await filters(p).locator('[name=period]').selectOption('month');
    await totals(p,0,3,-3);
    await tab(p,'orders').click();
    const dateBasis=p.locator('[name=dateBasis]');
    await dateBasis.selectOption('activity');
    assert.equal(await orderLink(p,no).count(),1);
    assert((await p.locator('[data-earnings-scope]').innerText()).includes('金额为原单截至当前累计'));
    await checkListedOrder(p,no,[16,0,0],[16,0,13,13,3,3],{timing:/待退给下级\s*\$16\.00/});
    await checkReconciliationSummary(p.locator('[data-earnings-order-totals]'),[16,0,0]);
    await dateBasis.selectOption('created');
    assert.equal(await orderLink(p,no).count(),0);
    await checkReconciliationSummary(p.locator('[data-earnings-order-totals]'),[0,0,0]);
    await card(p,'reversed').click();
    assert.equal(await orderLink(p,no).count(),1);
    const statuses=async()=>{
      const d=await a('channels'),s=d.walletSales.find(s=>s.orderNo===no);
      return [s.credits,s.refunded,s.outstanding,s.net];
    };
    assert.deepEqual(await statuses(),[1300,0,1600,0]);
    const period=filters(p).locator('[name=period]');
    await period.selectOption('previous');
    await totals(p,3,0,3);
    // Even a range with no refund postings must expose outstanding manual refunds.
    assert((await card(p,'refund').innerText()).includes('$16.00'));
    await card(p,'refund').click();await work.click();
    await record('parent_refund','CROSS-REFUND-16');
    assert.deepEqual(await statuses(),[1300,1600,0,0]);
    await go(p,'渠道收益');
    await period.selectOption('month');await totals(p,0,3,-3);
    await tab(p,'orders').click();await dateBasis.selectOption('activity');
    await checkListedOrder(p,no,[0,0,0]);
    assert((await card(p,'refund').innerText()).includes('$0.00'));
    await tab(p,'journal').click();
    await filters(p).locator('[name=query]').fill('CROSS-REFUND-16');
    await orderLink(p,no).first().click();
    const drawer=await p.locator('#portal-original').innerText();
    assert(drawer.includes('CROSS-PAY-16') && drawer.includes('CROSS-REFUND-16'));
    console.log('PASS 上月确认 3.00、本月冲回 3.00、净差价 -3.00，逐单待退 16.00，A 实退后待退归零、收益未重复冲回');
    await checkRoundedReversal(p,root,fixture);
  }finally{await browser.close();}
}

module.exports={checkThreeOrderEarnings};
if(require.main===module)runLocalSite(checkCrossMonthAndPending).catch(e=>{console.error(e);process.exitCode=1;});
