const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const c=vm.createContext({crypto:webcrypto});
for(const file of ['shared/finance.js','worker/channel-distribution.js'])vm.runInContext(fs.readFileSync(file,'utf8'),c);
vm.runInContext("function isVoidedOrder(o){return o.fulfillmentStatus==='已取消'}",c);
const items=['A','B'].map(sku=>({sku,category:'货盘',currency:'CNY',price:10,base:8,qty:2}));
const orders=items.map(i=>({orderNo:'FX',distributor:'二级',sku:i.sku,qty:i.qty,fxQuote:{rate:7},distributorPrice:1.428571,fulfillmentStatus:'已签收',
  orderReviewStatus:'已确认',orderStatus:'已完成',paymentStatus:'已付款',paymentReview:'approved',paidAmount:5.71,shipping:0,logisticsFeeSnapshot:0,operationFeeSnapshot:0}));
const state={customers:[{id:'p',name:'一级'},{id:'b',name:'二级'}],orders,skus:[],channelProgram:{requests:[],links:[],rules:[],sales:[{parentId:'p',childId:'b',orderNo:'FX',items}],payouts:[],refunds:[]}};
const sale=()=>c.channelSales(state)[0];
assert.equal(sale().goods,571);assert.equal(sale().gross,114);assert.equal(sale().available,114);
for(const l of orders) Object.assign(l,{cod:true,collectionAmount:5.71,settlementStatus:'待返款'});
assert.equal(sale().available,0);
for(const l of orders) Object.assign(l,{settlementStatus:'分销商已确认',creditDebt:1});
assert.equal(sale().available,0);
for(const l of orders) l.creditDebt=0;
assert.equal(sale().available,114);
const actor={role:'distributor',distributorId:'b',username:'buyer'};
for(const sku of ['B','A','B','A']) {
  c.channelMutate(state,actor,{action:'refund',kind:'goods',sku,qty:1,reason:'分次退货',orderNo:'FX'});
  const row=state.channelProgram.refunds.at(-1);
  assert.equal(sale().available,0);
  row.status='已退款';
}
assert.equal(sale().reversal,114);assert.equal(sale().refundAmount,571);assert.equal(sale().available,0);
console.log('PASS locked CNY rounding, separate SKU refunds, COD and open credit holds');
