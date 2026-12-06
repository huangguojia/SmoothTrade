const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js', 'utf8');
function section(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, start);
  return app.slice(from, to);
}
const orderNo = 'SO-261201-0024', distributor = '测试分销商';
const db = {skus:[], orders:[]};
let drawer;
const ui = vm.createContext({
  currentRole:'distributor', db, distributorProfile:()=>({name:distributor}),
  money:n=>'$'+Number(n).toFixed(2), esc:String, status:String, reviewBadge:String, paymentBadge:String,
  table:(headers,rows)=>rows[0][headers.indexOf('费用与抵扣')],
  showDrawer:(_type,_title,html)=>{drawer=html;}, byId:()=>null,
  orderRecipientSection:()=>'', orderSkuPreview:()=>'', orderFxDetail:()=>'',
  refundRecordDetail:()=>'', cancellationRefundDetail:()=>'',
  distributorStatementDetail:()=>'', paymentProofPicker:()=>'', codFundingDetail:()=>'',
});
vm.runInContext([
  fs.readFileSync('shared/finance.js','utf8'),
  section('const proofActions =', 'function openOrderPaymentProofs('),
  section('function isVoidedOrder(', 'function orderGroups('),
  section('function orderCharges(', 'function availableOrderRefund('),
  section('function orderPaymentBadge(', 'function orderStatusLegend('),
  section('function orderReviewState(', 'function orderReviewItems('),
  section('function codSettlementAmount(', 'function distributorRefundMetric('),
  section('function distributorOrderNextStep(', 'function sortedDistributorOrders('),
  section('function distributorPaymentAction(', 'function distributorOrderResults('),
  section('function statementOrderLink(', 'async function openLatestStatementOrder('),
  section('function openDistributorPaymentV44(', 'async function submitDistributorPaymentV44('),
  section('function codOrderDetail(', 'byId("workspace-content").addEventListener'),
].join('\n'),ui);

// This order moved from awaiting payment to paid. Source allocations and charges
// belong to the order header, while goods are spread over four order lines.
function render(changes={},withPayment=false) {
  db.orders=[12.72,30.53,40.70,18.44].map((price,i)=>({
    orderNo, distributor, sku:'SKU-'+i, qty:1, salePrice:price, distributorPrice:price,
    orderReviewStatus:'已确认', paymentStatus:'待付款', fulfillmentStatus:'待采购',
    ...(!i?{refundBalanceUsed:35.25,operationFeeSnapshot:35,logisticsFeeSnapshot:20,paymentDue:122.14,creditDebt:0}:{}),
    ...changes,
    ...(i?{refundBalanceUsed:0,creditDebt:0,paymentDue:0,paidAmount:0}:{}),
  }));
  const list=ui.distributorOrdersTable([db.orders]);
  ui.openOrderDetail(orderNo);
  const views=[list,drawer];
  if(withPayment){ui.openDistributorPaymentV44(orderNo);views.push(drawer);}
  return views.map(html=>html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim());
}
function expectAmounts(views,used,due,debt) {
  for(const text of views) {
    assert(text.includes('已用历史待返余额 $'+used),text);
    assert(text.includes('本单待付 $'+due),text);
    if(debt)assert(text.includes('负余额 $'+debt),text);
    else assert.doesNotMatch(text,/负余额/);
  }
}
expectAmounts(render({},true),'35.25','122.14');
assert.match(drawer,/id="dist-paid-amount"[^>]*value="122\.14"/);
expectAmounts(render({paymentStatus:'已付款',paidAmount:122.14,paymentDue:0,paymentReview:'approved'}),'35.25','0.00');
expectAmounts(render({paymentStatus:'已付款',paidAmount:122.14,paymentDue:undefined,paymentReview:'approved'}),'35.25','0.00');
expectAmounts(render({creditDebt:2.5},true),'35.25','122.14','2.50');
expectAmounts(render({refundBalanceUsed:0,paymentDue:157.39},true),'0.00','157.39');
assert.doesNotMatch(drawer,/order-offset-details/);

const offset = {kind:'跨单抵扣',key:'offset',orderNo,sourceOrderNo:'R10-S1',amount:4,state:'已抵扣'};
db.distributorStatement = [
  offset, {...offset, amount:2, state:'已对账'}, {...offset, sourceOrderNo:'', amount:1.25, state:'待核对'},
  {...offset, orderNo:'OTHER-TARGET', sourceOrderNo:orderNo},
  {...offset, kind:'抵扣修正历史', key:'reversed:old', sourceOrderNo:'OLD-SOURCE', amount:0},
  {...offset, key:'restored', sourceOrderNo:'RETURNED', state:'已退回原单'},
];
render({refundBalanceUsed:7.25});
const disclosure = drawer.match(/<details class="order-offset-details">([\s\S]*?)<\/details>/)[1];
assert.equal((disclosure.match(/data-funding-order="R10-S1"/g)||[]).length,2);
assert.match(disclosure,/来源待核对<\/td><td>\$1\.25<\/td><td>待核对/);
assert.match(disclosure,/明细合计<\/th><td>\$7\.25/);
assert.doesNotMatch(disclosure,/OLD-SOURCE|OTHER-TARGET|RETURNED|跨单抵扣金额不符/);
render({refundBalanceUsed:6});
assert.match(drawer,/跨单抵扣金额不符.*差额.*\$1\.25/);
db.distributorStatement = [];
render({refundBalanceUsed:0});
assert.doesNotMatch(drawer,/order-offset-details/);

for(const state of [{orderReviewStatus:'待运营审核'},{fxPending:true}]) {
  for(const text of render(state))assert.doesNotMatch(text,/已用历史待返余额|本单待付/);
}
for(const text of render({cancellationStatus:'已退款',fulfillmentStatus:'已取消'})) {
  assert.doesNotMatch(text,/本单待付 \$122\.14/);
}
const cod=render({cod:true,collectionAmount:200,settlementStatus:'待付款审核'},true);
for(const text of cod)assert.doesNotMatch(text,/已用历史待返余额|本单待付/);
assert(cod[1].includes('代收结算明细'));assert(cod[2].includes('代收结算明细'));

// Channel payments have ledger receipts, independent of file attachments.
vm.runInContext([
  section('function statementReference(', 'function statementGapProgress('),
  section('function distributorStatementDetail(', 'function statementBalanceSummaries('),
].join('\n'),ui);
ui.statementBalanceSummaries=()=>'';
ui.statementStatus=row=>row.state;
const prepaid={channelModel:'prepaid', orderReviewStatus:'已确认', paymentStatus:'已付款', parentReceived:68.23};
for(const [method,kind] of [['direct','一级收款'],['balance','二级余额支付']]){
  db.distributorStatement=[
    {orderNo,kind,amount:68.23,reference:'UAT-THIS-RECEIPT',voucher:'模拟凭证',state:'已到账'},
    {orderNo:'OTHER',kind,amount:1,reference:'OTHER-RECEIPT',state:'已到账'},
  ];
  render({...prepaid,channelRetailMethod:method});
  assert(drawer.includes(kind+'</span> $68.23'));
  assert.match(drawer,/UAT-THIS-RECEIPT/);
  assert.match(drawer,/模拟凭证/);
  assert.doesNotMatch(drawer,/OTHER-RECEIPT|尚未提交付款凭证|待返余额抵扣，无单独付款凭证|<h4>付款凭证/);
}
db.distributorStatement=[];
render({...prepaid,parentReceived:0,orderReviewStatus:'待运营审核',paymentStatus:'待付款'});
assert.doesNotMatch(drawer,/尚未提交付款凭证|UAT-THIS-RECEIPT/);
assert.match(ui.orderPaymentProofs(prepaid),/渠道流水/);
assert.match(ui.orderPaymentProofs({}),/尚未提交付款凭证/);
assert.match(ui.orderPaymentProofs({refundBalanceUsed:12}),/待返余额抵扣，无单独付款凭证/);
render({...prepaid,paymentProofs:[{key:'primary',name:'receipt.pdf'}],supplementProofKey:'extra'});
assert.match(drawer,/付款凭证<\/h4>.*receipt\.pdf.*\/api\/payment-proofs\/primary/);
assert.match(drawer,/补差额凭证<\/h4>.*\/api\/payment-proofs\/extra/);
console.log('PASS distributor order list, details and payment show consistent applied balance and outstanding amounts');
