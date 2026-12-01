const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const app = readFileSync('src/app.js','utf8');
const ctx = vm.createContext({
  orderFulfillmentRoute: o => o.fulfillmentMode || 'warehouse',
  db:{skus:[]},opsOrderFlow:'all', opsOrderSearch:'', opsOrderType:'all',
  panel: (_title,_hint,html)=>html, table: (_headers,rows)=>rows[0].join(' '),
  esc:String, money:String, status:String, orderCharges:()=>({}), codCalc:()=>({}), codSettlementText:()=>'',
  orderDateCell:()=>'', orderSkuPreview:()=>'', reviewBadge:()=>'', orderPaymentBadge:()=>'',
  fulfillmentBadge:()=>'', logisticsBadge:()=>'', fulfillmentSourceLabel:()=>'', refundNotePreview:()=>'',
});
function load(first,next) {
  const start=app.indexOf('function '+first+'('), end=app.indexOf('function '+next+'(',start);
  assert(start>=0 && end>start);
  vm.runInContext(app.slice(start,end),ctx);
}
load('isVoidedOrder','orderGroups');
load('orderReviewState','orderReviewItems');
load('needsSupplierAssignment','fulfillmentSourceLabel');
load('orderTrackingMarkup','orderStatusLegend');
load('operationsOrderNextStep','sortedOperationsOrders');
load('operationsOrderMatchesFlow','operationsOrderResults');
load('operationsWorkQueue','openCollectionRates');
const base={orderNo:'A',orderReviewStatus:'已确认',paymentStatus:'待付款',fulfillmentStatus:'待锁库',cod:true};
const cases=[
  [{orderReviewStatus:'待运营审核',paymentStatus:'审核中'},['review'],'data-review-order-open'],
  [{paymentStatus:'审核中'},['payment_review'],'data-review='],
  [{paymentStatus:'付款异常'},['payment_review','exception'],'data-review='],
  [{},['waiting_payment'],'data-guarantee-shipping'],
  [{paymentStatus:'待补差额',paymentReview:'cod_verified'},['waiting_payment'],'data-retry-cod-balance'],
  [{paymentStatus:'已付款',fulfillmentStatus:'待采购'},['fulfillment'],'分配履约供应商'],
  [{paymentStatus:'已付款',fulfillmentMode:'supplier',fulfillmentStatus:'待发货'},['fulfillment'],'跟进供应商履约'],
  [{paymentStatus:'付款异常',cancellationStatus:'待运营审核'},['exception'],'data-review-cancel'],
  [{paymentStatus:'审核中',fulfillmentStatus:'已取消'},['complete'],'查看明细'],
];
const groups=cases.map(([fields],i)=>[{...base,...fields,orderNo:String(i)}]);
ctx.sortedOperationsOrders=()=>groups;
const queue=ctx.operationsWorkQueue();
for (const flow of ['review','payment_review','waiting_payment','fulfillment','exception','complete']) {
  ctx.opsOrderFlow=flow;
  const expected=groups.filter((_,i)=>cases[i][1].includes(flow));
  assert.deepEqual(Array.from(ctx.filteredOperationsOrders(groups)),expected,flow);
  if (!['waiting_payment','complete'].includes(flow))
    assert.match(queue,new RegExp('data-ops-queue="'+flow+'"><strong>[^<]+</strong><span>'+expected.length+' 笔'));
}
for (const [i,g] of groups.entries()) {
  const row=ctx.operationsOrdersTable([g]);
  assert(row.includes(cases[i][2]));
  if(cases[i][1].includes('fulfillment'))assert(row.includes((g[0].fulfillmentMode==='supplier'?'data-follow-fulfillment':'data-fulfillment-source')+'="'+g[0].orderNo+'"'));
  assert.equal(row.includes('data-review='),cases[i][2]==='data-review=');
  assert.equal(row.includes('data-guarantee-shipping'),cases[i][2]==='data-guarantee-shipping');
}
load('orderSkuPreview','refundNotePreview');
ctx.currentRole='operations';ctx.db={skus:[]};ctx.opsOrderFlow='all';ctx.opsOrderSearch='second-parcel';
const platform={...base,sku:'PLAT',fulfillmentMode:'supplier',fulfillmentStatus:'待发货',paymentStatus:'已付款',qty:3};
const external={...platform,sku:'EXT',qty:2,carrier:'UPS',trackingNo:'SECOND-PARCEL'};
const split=[platform,external];
assert.equal(ctx.filteredOperationsOrders([split]).length,1);
for(const group of [split,[external,platform]]){
  const html=ctx.operationsOrdersTable([group]);
  for(const text of ['部分发货','SECOND-PARCEL','库存见供应商履约'])assert(html.includes(text));
  for(const text of ['尚无物流单号','可用 0','data-confirm-delivery'])assert(!html.includes(text));
}
ctx.db.channelParents={A:'一级合作方'};ctx.opsOrderSearch='一级合作方';
assert.equal(ctx.filteredOperationsOrders([split]).length,1);
assert.match(ctx.operationsOrdersTable([split]),/所属一级 · 一级合作方/);
ctx.opsOrderSearch='其他一级';
assert.equal(ctx.filteredOperationsOrders([split]).length,0);
platform.carrier='UPS';platform.trackingNo='FIRST-PARCEL';
assert.match(ctx.orderTrackingMarkup(split),/FIRST-PARCEL.*SECOND-PARCEL/);
assert.equal(ctx.orderTrackingMarkup([external,external]),'<small>UPS · SECOND-PARCEL</small>');
console.log('PASS operations queues, counts, cash review, guarantee and warehouse handoff');
