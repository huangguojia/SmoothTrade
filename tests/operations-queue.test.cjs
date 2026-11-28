const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const app = readFileSync('src/app.js','utf8');
const ctx = vm.createContext({
  orderFulfillmentRoute: o => o.fulfillmentMode || 'warehouse',
  opsOrderFlow:'all', opsOrderSearch:'', opsOrderType:'all',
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
  [{paymentStatus:'已付款',fulfillmentStatus:'待采购'},['fulfillment'],'跟进供应商履约'],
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
  if(cases[i][1].includes('fulfillment'))assert(row.includes('data-follow-fulfillment="'+g[0].orderNo+'"'));
  assert.equal(row.includes('data-review='),cases[i][2]==='data-review=');
  assert.equal(row.includes('data-guarantee-shipping'),cases[i][2]==='data-guarantee-shipping');
}
console.log('PASS operations queues, counts, cash review, guarantee and warehouse handoff');
