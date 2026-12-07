const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn,shipTestOrder}=require('../helpers/local-site.cjs');
const {check,dollar}=require('./workspace-helpers.cjs');
const {settlementTab,acknowledgeBill,createBatch,openBatch}=require('./supplier-settlement-round.cjs');

async function acceptReturnOffset(origin,password,oldNo,expectedReceipt,{stopBeforePayment=false}={}){
 const names=['sup.r1.self','sup.r1.ext','operations','finance','distributor','buyer.r1@example.test'];
 const [own,ext,ops,finance,parent,buyer]=await Promise.all(names.map(n=>signIn(origin,n,password)));
 const endpoint='supplier-settlements';
 const get=(api,id)=>api(endpoint+'/'+id);
 const sourceId=(await own(endpoint)).batches.find(b=>b.orderNos.includes(oldNo)).id;
 const extId=(await ext(endpoint)).batches.find(b=>b.orderNos.includes(oldNo)).id;
 const opening=await get(own,sourceId),external=await get(ext,extId);
 const [credit]=opening.stockReturns;
 assert(credit.receiptId && (!expectedReceipt||expectedReceipt===credit.receiptId));
 check('原单/结算单/入库单/可抵扣美分',[oldNo,sourceId,credit.receiptId,credit.availableCents],[oldNo,sourceId,credit.receiptId,800]);
 const originalRetail=async()=>{
  const ch=await finance('channels');
  return [ch.walletSales,ch.refunds,ch.walletEntries].map(rows=>rows.filter(r=>r.orderNo===oldNo));
 };
 const priorRetail=await originalRetail(),priorReceipts=(await own('suppliers/stock-returns')).rows;
 const wallet=(await finance('channels')).wallets.find(w=>w.available===1000);
 assert(wallet);
 const post=(api,action,fields)=>api('channels',{action,requestId:randomUUID(),...fields});
 await post(finance,'topup',{parentId:wallet.parentId,amount:13,reference:'UAT-R4-DEP-13',voucher:'模拟充值'});
 const {orderNos:[no]}=await buyer('orders/actions/create',{requestId:randomUUID(),order:{
  date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),referenceNo:'UAT-R4-SELF-16',recipientName:'验收',
  address1:'1 Test Road',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items:[{sku:'CH-A',qty:2}]}});
 assert.notEqual(no,oldNo);
 const sale=(await parent('channels')).walletSales.find(s=>s.orderNo===no);
 check('新订单及B应付/A冻结（美分）',[no,sale.due,sale.reserved],[no,2700,2300]);
 await post(parent,'parent_receipt',{orderNo:no,holdId:sale.holdId,amount:27,reference:'UAT-R4-BUY-27',voucher:'模拟收款'});
 const {supplierId}=(await own('session')).user;
 await ops('orders/'+no+'/actions/review_order',{approved:true,operation:3,logistics:0,assignments:[{sku:'CH-A',supplierId,origin:'国内发货'}]});
 await shipTestOrder(own,no,'UAT-R4-CH-A');
 await ops('orders/'+no+'/actions/delivery',{});
 const perf=await own('suppliers/performance');
 check('本次发出2件后自营现存',perf.stockRows.find(s=>s.sku==='CH-A').onHand,0);
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
 try{
  const errors=[];
  async function login(name){
   const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
   p.on('dialog',d=>d.accept());p.on('pageerror',e=>errors.push(e.message));
   assert((await p.request.post(origin+'/api/login',{data:{username:name,password}})).ok());
   await p.goto(origin);return p;
  }
  const [sp,op,fp]=await Promise.all([names[0],names[2],names[3]].map(login));
  const vendor={page:sp,name:'国内货盘',amount:16};
  await acknowledgeBill(vendor,no);await createBatch(vendor,no);
  const target=vendor.id,actionPath=endpoint+'/'+target+'/action';
  async function drawer(p,role,id,order){
   const list=await settlementTab(p,role,'batches');
   await p.locator('#settlement-query').fill(order);
   return openBatch(p,list,id);
  }
  async function act(p,button){
   const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/'+actionPath),button.click()]);
   assert(res.ok(),JSON.stringify(await res.json()));
   return res.request().postDataJSON();
  }
  async function stage(status,offset,cash,left,arrived){
   for(const [role,p,api] of [['供应商',sp,own],['运营',op,ops],['财务',fp,finance]]){
    const d=await get(api,target),b=d.batch;
    check(role+' '+status+' 原应付/抵扣/已付/剩余/到账（美分）',
     [b.total_cents,b.offset_cents,b.paid_cents,b.remaining_cents,b.confirmed_cents],[1600,offset,cash,left,arrived]);
    assert.equal(b.status,status);
    const view=await drawer(p,role,target,no);
    check(role+' 页面金额',await view.locator('.settlement-detail-totals strong').allInnerTexts(),
     (offset?[1600,offset,cash,left,arrived]:[1600,cash,left,arrived]).map(c=>dollar(c/100)));
    assert.deepEqual(d.items.map(i=>[i.order_no,i.offset_cents,i.paid_cents,i.remaining_cents]),[[no,offset,cash,left]]);
    await p.locator('#close-drawer').click();
   }
  }
  await stage('待审核',0,0,1600,0);
  let view=await drawer(op,'运营',target,no);
  await view.locator('#settlement-return-offset').selectOption(credit.receiptId);
  assert.match(await view.locator('#settlement-offset-preview').innerText(),/\$8\.00/);
  const review=await act(op,view.locator('[data-settlement-action=approve]'));
  await ops(actionPath,review,409);
  console.log('重复审核 HTTP 409');
  await stage('待付款',800,0,800,0);
  if(stopBeforePayment){
   assert.equal((await get(own,target)).payments.length,0);
   assert.equal((await get(own,sourceId)).stockReturns[0].availableCents,0);
   assert.deepEqual(errors,[]);
   console.log('已抵扣未付检查点',no,target);
   return no;
  }
  await finance(actionPath,{action:'pay',version:(await get(finance,target)).batch.version,amount:16,reference:'UAT-R4-OVER',requestId:randomUUID()},422);
  console.log('超出剩余应付的 $16 付款 HTTP 422');
  view=await drawer(fp,'财务',target,no);
  assert.equal(Number(await view.locator('#settlement-pay-amount').inputValue()),8);
  const ref='UAT-R4-NET-8';
  await view.locator('#settlement-pay-reference').fill(ref);
  await view.locator('#settlement-pay-file').setInputFiles({name:ref+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nUAT R4\n%%EOF')});
  const payment=await act(fp,view.locator('[data-settlement-action=pay]'));
  await finance(actionPath,payment,200);
  await finance(actionPath,{...payment,requestId:randomUUID()},409);
  console.log('同一付款请求重放 HTTP 200，新请求重复付款 HTTP 409');
  await stage('待确认到账',800,800,0,0);
  view=await drawer(sp,'供应商',target,no);
  const confirmed=await act(sp,view.locator('[data-settlement-action=confirm]'));
  await own(actionPath,confirmed,409);
  console.log('重复确认到账 HTTP 409');
  await stage('已结清',800,800,0,800);
  for(const [role,p,api] of [['供应商',sp,own],['运营',op,ops],['财务',fp,finance]]){
   const from=await get(api,sourceId),to=await get(api,target);
   assert.equal(from.stockReturns[0].availableCents,0);assert.equal(from.stockReturns[0].usedCents,800);
   assert.deepEqual([from.batch.status,from.batch.paid_cents,from.batch.confirmed_cents],['已结清',1600,1600]);
   assert.deepEqual(from.payments,opening.payments);assert.deepEqual(from.allocations,opening.allocations);
   assert.deepEqual(to.returnOffsets,from.returnOffsets);
   check(role+' 同笔抵扣的两端',to.returnOffsets.map(o=>[o.source_order_no,o.target_order_no,o.receipt_id,o.amount_cents]),[[oldNo,no,credit.receiptId,800]]);
   assert.deepEqual(to.payments.map(p=>[p.reference,p.amount_cents,p.arrived_cents]),[[ref,800,800]]);
   assert.deepEqual(to.allocations.map(a=>[a.task_id,a.amount_cents]),[[to.items[0].task_id,800]]);
   await drawer(p,role,sourceId,oldNo);
   for(const id of [target,sourceId]){
    await p.locator('#settlement-detail [data-return-offset-link] [data-settlement-open="'+id+'"]').click();
    await p.locator('#drawer-title').getByText(id,{exact:true}).waitFor();
   }
   await p.locator('#close-drawer').click();
  }
  assert.deepEqual(await get(ext,extId),external);
  assert.deepEqual((await own('suppliers/stock-returns')).rows,priorReceipts);
  const [sales,refunds,entries]=await originalRetail();
  assert.deepEqual(sales,priorRetail[0]);assert.deepEqual(refunds,priorRetail[1]);
  // The new buyer order may use the prior platform refund to fund its hold.
  const posted=rows=>rows.map(({fundingUses,...e})=>e);
  assert.deepEqual(posted(entries),posted(priorRetail[2]));
  check('外部实际付款/到账/抵扣（美分）',[external.batch.paid_cents,external.batch.confirmed_cents,external.batch.offset_cents],[700,700,0]);
  const margin=(await own('suppliers/performance')).profitRows.filter(r=>r.kind==='refund'&&r.orderNo===oldNo);
  check('原自营SKU供货收入冲减（美分）',margin.map(r=>[r.sku,r.revenueCents]),[['CH-A',-800]]);
  assert.deepEqual(errors,[]);
  console.log('PASS 第四轮',oldNo,sourceId,'→',no,target,'实付流水',ref);
 }finally{await browser.close();}
}
module.exports={acceptReturnOffset};
