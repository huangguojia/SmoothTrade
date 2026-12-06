const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js', 'utf8');
function block(first, next) {
  return app.slice(app.indexOf('function ' + first + '('), app.indexOf('function ' + next + '('));
}
const ui = vm.createContext({esc:String, distOrderSearch:'', distOrderType:'all', db:{skus:[]}});
vm.runInContext(block('isVoidedOrder','orderGroups') + block('orderFulfillmentRoute','orderStatusLegend') +
  block('orderReviewState','orderReviewItems') + block('distributorOrderNextStep','distributorOrderDate') +
  block('distributorPurchaseStage','purchaseOrderCard') + block('filteredDistributorOrders','distributorOrdersTable'), ui);
const normal = {orderNo:'UI', orderReviewStatus:'已确认', paymentStatus:'待付款', fulfillmentStatus:'待锁库'};
const cod = {...normal, cod:true};
const paid = {...cod, paymentStatus:'已付款'};
function matches(lines, filter) {
  ui.distOrderFlow = filter;
  return ui.filteredDistributorOrders([lines]).length === 1;
}

for (const [order, label] of [
  [normal, '提交付款凭证'], [{...normal,paymentStatus:'付款异常'}, '提交付款凭证'],
  [cod, '提交代收资料'], [{...cod,paymentStatus:'待补差额'}, '补付代收差额'],
  [{...paid,guaranteeStatus:'已担保',settlementStatus:'代收待到账'}, '提交代收资料'],
  [{...normal,cancellationStatus:'已驳回'}, '提交付款凭证'],
]) assert(ui.distributorPaymentAction(order).includes(label));
for (const changes of [
  {orderReviewStatus:'待运营审核'}, {orderReviewStatus:'审核驳回'}, {paymentStatus:'审核中'},
  {paymentStatus:'已付款'}, {cancellationStatus:'待运营审核'}, {cancellationStatus:'待退款'},
  {orderStatus:'已取消'}, {fulfillmentStatus:'已取消'}, {orderStatus:'取消待退款'}, {cancellationStatus:'已退款'},
]) assert.equal(ui.distributorPaymentAction({...normal,...changes}), '');

const remitted = {...paid,settlementStatus:'运营已返款'};
assert.match(ui.distributorRefundActions(remitted), /data-confirm-refund=/);
assert.match(ui.distributorRefundActions(remitted), /data-report-refund=/);
for (const changes of [{settlementStatus:'分销商已确认'}, {settlementStatus:'返款异常'}, {cancellationStatus:'待运营审核'}, {orderStatus:'已取消'}])
  assert.equal(ui.distributorRefundActions({...remitted,...changes}), '');

const shipped = {...paid,fulfillmentStatus:'已发货',trackingNo:'A'};
const waiting = {...paid,fulfillmentStatus:'待发货'};
for (const lines of [[waiting,shipped],[shipped,waiting]]) {
  assert.equal(ui.distributorOrderNextStep(lines[0], lines).label, '部分发货');
  assert(matches(lines, 'fulfillment'));
  assert(!matches(lines, 'shipped'));
}
assert(matches([shipped], 'shipped'));
for (const changes of [{orderStatus:'已取消'}, {orderStatus:'取消待退款'}, {cancellationStatus:'待运营审核'}]) {
  const stopped = {...shipped,settlementStatus:'待返款',...changes};
  for (const filter of ['shipped','fulfillment','refund','mine']) assert(!matches([stopped], filter));
}
assert(matches([{...paid,fulfillmentStatus:'已签收',creditDebt:2}], 'refund'));
assert(!matches([{...paid,fulfillmentStatus:''}], 'complete'));
console.log('PASS distributor payments, refunds, cancellation and split-shipment filters');
