const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {go,write,readRow,check,dollar}=require('./workspace-helpers.cjs');
const {settlementTab,openBatch}=require('./supplier-settlement-round.cjs');

async function acceptPhysicalReturn(origin,password,no,expected={}) {
  const names=['sup.r1.self','sup.r1.ext','finance','operations','distributor','buyer.r1@example.test'];
  const [own,external,finance,ops,parent,buyer]=await Promise.all(names.map(name=>signIn(origin,name,password)));
  const path='suppliers/stock-returns';
  const [refund]=(await own(path)).rows.filter(r=>r.orderNo===no);
  assert(refund?.refundId);
  if(expected.refundId)assert.equal(refund.refundId,expected.refundId);
  check('收货前售后与原出库',[no,refund.status,refund.sku,refund.qty,refund.costCents],[no,'待签收入库','CH-A',1,500]);
  check('外部供应商可见退货',(await external(path)).rows,[]);
  const body={refundId:refund.refundId};
  await external(path,body,404);
  await ops(path,body,403);
  await buyer(path,body,403);
  const accounts=async()=>Promise.all([buyer,parent,finance].map(api=>api('channels')));
  const priorAccounts=await accounts();
  const sale=priorAccounts[2].walletSales.find(s=>s.orderNo===no);
  check('B 原付/已退，平台原扣/已退，A 净收益（美分）',
    [sale.received,sale.refunded,sale.charged,sale.credits,sale.net],[3900,1200,3300,1000,400]);
  const [ownBatch]=(await own('supplier-settlements')).batches.filter(b=>b.orderNos.includes(no));
  const [extBatch]=(await external('supplier-settlements')).batches.filter(b=>b.orderNos.includes(no));
  if(expected.ownBatch)assert.deepEqual([ownBatch.id,extBatch.id],[expected.ownBatch,expected.extBatch]);
  const detail=id=>finance('supplier-settlements/'+id);
  const [beforeOwn,beforeExt]=await Promise.all([detail(ownBatch.id),detail(extBatch.id)]);
  const beforeState=(await own('state')).state;
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const errors=[];
  async function pageFor(name){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1366,height:900}});
    assert((await page.request.post(origin+'/api/login',{data:{username:name,password}})).ok());
    page.on('dialog',d=>d.accept());page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin);return page;
  }
  try{
    const [supplier,stale,opPage,financePage,extPage]=await Promise.all([names[0],names[0],names[3],names[2],names[1]].map(pageFor));
    async function stock(qty){
      const report=await own('suppliers/performance');
      const s=report.stockRows.find(r=>r.sku==='CH-A');
      check('供应商库存：现存 / 可用 / 单位成本 / 货值（美分）',[s.onHand,s.available,s.unitCost,s.stockValueCents],[qty,qty,5,qty*500]);
      const opsProducts=(await ops('suppliers/catalog')).products;
      check('运营货盘可用量',['CH-A','CH-B'].map(code=>opsProducts.find(p=>p.sku===code).availableQty),[qty,null]);
      const row=await readRow(supplier.locator('#supplier-valued-inventory'),'CH-A');
      check('库存页当前现存 / 可用 / 货值',[row['当前现存'],row['当前可用'],row['库存货值']],[String(qty),String(qty),dollar(qty*5)]);
    }
    await Promise.all([supplier,stale].map(p=>go(p,'库存管理')));
    await stock(1);
    const button=p=>p.locator('[data-receive-stock-return="'+refund.refundId+'"]');
    await button(stale).waitFor();
    const received=await write(supplier,button(supplier),'/stock-returns');
    await supplier.locator('#supplier-stock-returns').getByText(received.id,{exact:true}).waitFor();
    assert(received.id);
    console.log('签收入库单、售后单、原单',received.id,refund.refundId,refund.orderNo);
    const replay=await write(stale,button(stale),'/stock-returns');
    check('旧页面重复签收返回原入库单',replay.id,received.id);
    const retries=await Promise.all([own(path,body,200),own(path,body,200)]);
    assert(retries.every(r=>r.id===received.id));
    await go(supplier,'库存管理');await stock(2);
    const receipts=(await own(path)).rows;
    check('签收后入库笔数、件数、成本、签收人',[receipts.length,receipts[0].qty,receipts[0].costCents,receipts[0].receivedBy],[1,1,500,names[0]]);
    const afterState=(await own('state')).state;
    assert.deepEqual(afterState.orders,beforeState.orders);
    assert.deepEqual(afterState.purchases,beforeState.purchases);
    check('外部平台库存流水',(await external('state')).state.stockReturns,[]);
    const [afterOwn,afterExt]=await Promise.all([detail(ownBatch.id),detail(extBatch.id)]);
    assert.deepEqual(afterExt,beforeExt);
    assert.deepEqual(afterOwn,{...beforeOwn,batch:{...beforeOwn.batch,stockReturnCount:1},stockReturns:afterOwn.stockReturns});
    check('自营原单已结清货款中的退货金额（美分）',afterOwn.stockReturns.map(r=>[r.receiptId,r.refundId,r.orderNo,r.qty,r.amountCents]),
      [[received.id,refund.refundId,no,1,800]]);
    for(const [p,role,batch,amount] of [[supplier,'供应商',ownBatch,16],[opPage,'运营',ownBatch,16],[financePage,'财务',ownBatch,16],[extPage,'供应商',extBatch,7]]){
      const content=await settlementTab(p,role,'batches');
      await p.locator('#settlement-query').fill(no);
      const drawer=await openBatch(p,content,batch.id);
      check(role+' 原结算单 '+batch.id+' 应结/已付/剩余/到账',await drawer.locator('.settlement-detail-totals strong').allTextContents(),[amount,amount,0,amount].map(dollar));
      const section=drawer.locator('[data-stock-return-reconciliation]');
      if(batch===ownBatch){
        const text=await section.innerText();
        for(const term of [no,refund.refundId,received.id,'CH-A × 1','$8.00','待核对'])assert(text.includes(term),term);
      }else assert.equal(await section.count(),0);
      await p.locator('#close-drawer').click();
    }
    assert.deepEqual(await accounts(),priorAccounts);
    const perf=await own('suppliers/performance');
    const ret=perf.profitRows.find(r=>r.kind==='stock_return' && r.orderNo===no);
    check('成本冲回与供货收入变动（美分）',[ret.costCents,ret.revenueCents],[-500,0]);
    const company=(await finance('reports/company-goods-margin')).rows.find(r=>r.kind==='退货入库' && r.orderNo===no);
    check('公司合并口径恢复自营出库成本（美分）',company.selfCostCents,-500);
    assert.deepEqual(errors,[]);
    console.log('PASS 原售后实物入库、旧页面与并发重试、两家结清款及渠道原账核对');
  }finally{await browser.close();}
}
module.exports={acceptPhysicalReturn};
