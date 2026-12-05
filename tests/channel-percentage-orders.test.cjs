const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {setup}=require('./channel-prepaid-journey.test.cjs');
const {runLocalSite}=require('./helpers/local-site.cjs');

runLocalSite(async(origin,password)=>{
  const {admin,ops,a,b,finance,child,parentId,post,draft,review}=await setup(origin,password);
  await post(finance,'topup',{parentId,amount:100,reference:'RATE-TEST',voucher:'RATE-100'});
  const product='CH-B',category='外部货盘';
  const rule={childId:child.id,scope:'category',key:category,currency:'USD'};
  const orderNos=[];
  async function buy(){
    const {orderNos:[no]}=await b('orders/actions/create',{requestId:randomUUID(),
      order:{...draft,referenceNo:'RATE-'+orderNos.length,items:[{sku:product,qty:1}]}});
    orderNos.push(no);
  }
  await buy();
  await post(a,'price',{...rule,expectedRule:2,rate:30});await buy();
  async function changeBase(value,expected){
    await admin('customers/'+parentId+'/pricing',{kind:'sku',key:product,value,expected,reason:'比例规则的基价验收'});
  }
  await changeBase(12,null);await buy();
  await changeBase(8,12);await buy();
  await post(a,'price',{...rule,scope:'sku',key:product,expectedBase:8,expectedRule:null,expectedCategoryRule:'30%',unitPrice:10});
  await changeBase(12,8);await buy();
  const restore={...rule,scope:'sku',key:product,expectedRule:2,expectedCategoryRule:'30%',inherit:true};
  const stale=await post(a,'price',{...restore,expectedBase:8},409);
  assert.match(stale.error,/一级采购价已变更/);
  await post(a,'price',{...restore,expectedBase:12});await buy();
  await changeBase(8,12);await buy();
  const history=await a('channels');
  const snapshots=orderNos.map(no=>history.sales.find(s=>s.orderNo===no).items[0]);
  assert.deepEqual(snapshots.map(i=>[i.sku,i.currency,i.base,i.price]),[
    [product,'USD',10,12],[product,'USD',10,13],[product,'USD',12,15.60],[product,'USD',8,10.40],[product,'USD',12,14],
    [product,'USD',12,15.60],[product,'USD',8,10.40]]);
  assert.deepEqual(orderNos.map(no=>history.walletSales.find(s=>s.orderNo===no).due),[1500,1600,1860,1340,1700,1860,1340]);
  // The original direct payment and both cancellation legs must use the order's locked prices.
  const original=history.walletSales.find(s=>s.orderNo===orderNos[1]);
  const path='orders/'+original.orderNo+'/actions/';
  await post(a,'parent_receipt',{orderNo:original.orderNo,holdId:original.holdId,amount:16,reference:'RATE-PAY',voucher:'PAY'});
  await ops(path+'review_order',{...review,assignments:review.assignments.filter(line=>line.sku===product)});
  await b(path+'request_cancel',{reason:'基价变更后发货前取消'});
  await ops(path+'decide_cancel',{approved:true,note:'同意整单取消'});
  const {id}=(await a('channels')).refunds.find(r=>r.orderNo===original.orderNo);
  await post(a,'parent_refund',{id,amount:13.4,reference:'RATE-NEW',voucher:'WRONG'},422);
  await post(a,'parent_refund',{id,amount:16,reference:'RATE-OLD',voucher:'REFUND'});
  const closed=await finance('channels'),sale=closed.walletSales.find(s=>s.orderNo===original.orderNo);
  assert.deepEqual([sale.due,sale.refunded,sale.charged,sale.credits,sale.gross,sale.reversal,sale.net],[1600,1600,1300,1300,300,300,0]);
  assert.deepEqual(closed.walletSales.filter(s=>s.orderNo!==original.orderNo),history.walletSales.filter(s=>s.orderNo!==original.orderNo));
  console.log('PASS historical orders, new checkout prices and amounts due through base and rule changes');
}).catch(e=>{console.error(e);process.exitCode=1;});
