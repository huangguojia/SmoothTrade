const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync('src/app.js', 'utf8');
const metrics = new Map();
const ui = vm.createContext({
  money: n => n,
  distOrderSearch:'', distOrderType:'normal', db:{skus:[]},
});
function section(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, start);
  return app.slice(from, to);
}
vm.runInContext([
  fs.readFileSync('shared/finance.js', 'utf8'),
  section('function isVoidedOrder(', 'function nextPurchaseBatch('),
  section('function orderCharges(', 'function codCalc('),
  section('function orderReviewState(', 'function orderReviewItems('),
  section('function isPartiallyShipped(', 'function logisticsBadge('),
  section('function distributorPurchaseStage(', 'function distributorHome('),
  section('function filteredDistributorOrders(', 'function distributorPaymentAction('),
].join('\n'), ui);

function line(orderNo, changes = {}) {
  return {orderNo, sku:'T', qty:1, distributorPrice:10, orderReviewStatus:'已确认',
    paymentStatus:'已付款', fulfillmentStatus:'待发货', ...changes};
}
function check(lines, expected) {
  metrics.clear();
  const groups = ui.orderGroups(lines);
  const html = ui.distributorPurchaseMetrics(groups);
  const report = ui.distributorPurchaseAmounts(groups);
  for (const [kind,label] of Object.entries({confirmed:'已确认订单金额',outstanding:'待结清采购款'})) {
    const card = html.match(new RegExp('data-purchase-amount="'+kind+'"[^>]*>([\\s\\S]*?)</button>'));
    assert(card && card[1].includes(label), label);
    const value = Number(card[1].match(/<strong>([\d.]+)<\/strong>/)[1]);
    assert.equal(Math.round(value * 100),report.rows.reduce((n,row)=>n + row[kind],0));
    metrics.set(label,value);
  }
  const filters = {all:'采购订单数',review:'待审核订单',fulfillment:'待发货订单',shipped:'运输中',delivered:'已签收'};
  const otherType = [line('COD',{cod:true})];
  for (const [flow,label] of Object.entries(filters)) {
    const card = html.match(new RegExp('data-purchase-flow="'+flow+'"[^>]*>([\\s\\S]*?)</button>'));
    assert(card && card[1].includes(label), label);
    const count = Number(card[1].match(/<strong>(\d+)<\/strong>/)[1]);
    metrics.set(label,count);
    ui.distOrderFlow = flow;
    const result = ui.filteredDistributorOrders([...groups,otherType]);
    assert.equal(result.length,count,label);
    assert(result.every(([o])=>!o.cod));
  }
  assert.deepEqual(Object.fromEntries(metrics), expected);
}
const empty = {采购订单数:0, 已确认订单金额:0, 待结清采购款:0, 待审核订单:0, 待发货订单:0, 运输中:0, 已签收:0};
check([], empty);
const channel = {channelModel:'prepaid', channelRetailTotal:68.23, parentReceived:0,
  orderReviewStatus:'待运营审核', paymentStatus:'待付款'};
check([line('B-1',channel)], {...empty,采购订单数:1,待审核订单:1,待结清采购款:68.23});
for (const channelRetailMethod of ['direct','balance']) {
  const paid = {...channel,channelRetailMethod,parentReceived:68.23};
  check([line('B-1',paid)], {...empty,采购订单数:1,待审核订单:1});
  check([line('B-1',{...paid,orderReviewStatus:'已确认',paymentStatus:'已付款'})],
    {...empty,采购订单数:1,已确认订单金额:68.23,待发货订单:1});
  check([line('B-1',{...paid,orderReviewStatus:'已确认',fulfillmentStatus:'已取消',parentRefunded:68.23})],
    {...empty,采购订单数:1});
}
check([
  line('SPLIT',{trackingNo:'TRACK',fulfillmentStatus:'已发货',operationFeeSnapshot:2,logisticsFeeSnapshot:3}),
  line('SPLIT',{sku:'T2',operationFeeSnapshot:2,logisticsFeeSnapshot:3}),
  line('IN-TRANSIT',{fulfillmentStatus:'已发货',trackingNo:'TRACK2'}),
  line('DELIVERED',{fulfillmentStatus:'已签收'}),
  line('OFFSET',{paymentStatus:'待付款',refundBalanceUsed:4}),
  line('REVIEW',{paymentStatus:'审核中',paymentDue:7}),
  line('CANCEL-PENDING',{paymentStatus:'待付款',cancellationStatus:'待运营审核'}),
  line('REJECTED',{orderReviewStatus:'审核驳回',paymentStatus:'待付款'}),
  line('FX',{orderReviewStatus:'待运营审核',paymentStatus:'待付款',fxPending:true}),
], {采购订单数:8, 已确认订单金额:75, 待结清采购款:13, 待审核订单:1, 待发货订单:1, 运输中:1, 已签收:1});
const mixed = ui.distributorPurchaseAmounts(ui.orderGroups([
  line('PAID',{...channel,parentReceived:68.23}),
  line('PART',{...channel,parentReceived:10.10}),
  line('APPROVED',{...channel,orderReviewStatus:'已确认',parentReceived:68.23}),
  line('VOID',{...channel,fulfillmentStatus:'已取消'}),line('COD',{cod:true}),
]));
const byNo = Object.fromEntries(mixed.rows.map(r=>[r.order.orderNo,[r.confirmed,r.outstanding,r.outstandingReason]]));
assert.deepEqual(byNo,{PAID:[0,0,'已结清'],PART:[0,5813,'待一级确认收款'],
  APPROVED:[6823,0,'已结清'],VOID:[0,0,'已取消']});
console.log('PASS purchase overview contributions, split shipments, pending receipts and canceled orders');
