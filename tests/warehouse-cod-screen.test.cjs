const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js','utf8');
const sku = {orderNo:'WH',cod:true,qty:3,distributorPrice:10,operationFeeSnapshot:2,logisticsFeeSnapshot:3,
  collectionMethod:'PayPal',collectionAmount:60,feeRate:5,fixedFee:1,paymentStatus:'已付款',settlementStatus:'待返款'};
let drawer;
const browser = vm.createContext({db:{orders:[sku]},money:n=>'$'+Number(n).toFixed(2),esc:String,
  status:label=>label,showDrawer:(type,title,html)=>{drawer=html;}});
function use(first,next) {
  const start=app.indexOf('function '+first+'('),end=app.indexOf('function '+next+'(',start);
  assert(start>=0 && end>start,first);
  vm.runInContext(app.slice(start,end).replace(/async\s*$/, ''),browser);
}
use('orderCharges','refundableBalance');
use('isVoidedOrder','orderGroups');
use('logisticsBadge','orderStatusLegend');
use('codSettlementAmount','distributorRefundMetric');
use('refundDeductions','completeRefund');
use('cancellationRefundDetail','openOrderDetail');
use('canFinanceReviewRefund','financeHome');

browser.openRefundDrawer('WH');
for(const [label,amount] of [['商品金额',30],['操作费',2],['物流费',3],['代收手续费',4]]) {
  assert(drawer.includes(label+'</span><strong>− $'+amount.toFixed(2)));
}
assert(drawer.includes('系统应返金额</span><strong>$21.00'));
function summary(fields,label) {
  const line={...sku,...fields};
  assert.equal(browser.codSettlementText(line,browser.codCalc([line])),label);
  const [caption,amount]=label.split(' ');
  assert(browser.codOrderDetail([line]).includes(caption+'</span><strong>'+amount));
}
summary({paymentStatus:'审核中'},'预计应返 $21.00');
summary({},'待返 $21.00');
summary({settlementStatus:'运营已返款',actualRefundAmount:21},'已返待确认 $21.00');
summary({settlementStatus:'返款异常',actualRefundAmount:20.99},'返款异常 $20.99');
summary({settlementStatus:'分销商已确认',refundConfirmedAmount:21},'已确认到账 $21.00');
summary({cancellationStatus:'待退款',cancellationRefundAmount:20,cancellationRefundedAmount:7},'待退余额 $13.00');
summary({cancellationStatus:'已退款',cancellationRefundedAmount:20},'已退款 $20.00');
const history=browser.cancellationRefundDetail({cancellationRefundAmount:20,cancellationRefundedAmount:7,
  cancellationRefunds:[{amount:7,reference:'REF-1',voucher:'voucher.pdf',method:'PayPal',note:'First payment'}]});
for(const expected of ['累计已退</span><strong>$7.00','待退余额</span><strong>$13.00','REF-1','voucher.pdf'])assert(history.includes(expected));
assert.equal(browser.logisticsBadge({fulfillmentStatus:'待采购',paymentStatus:'已付款'}),'待补货');
assert.equal(browser.logisticsBadge({fulfillmentStatus:'已取消'}),'已取消');
for(const status of ['运营已返款','分销商已确认'])assert(browser.canFinanceReviewRefund({...sku,settlementStatus:status}));
assert(!browser.canFinanceReviewRefund({...sku,settlementStatus:'返款异常'}));
assert(!browser.canFinanceReviewRefund({...sku,settlementStatus:'分销商已确认',financeRefundReviewed:true}));

// The issue form lives in the drawer, outside the orders table's click handler.
use('openRefundIssue','openNewCustomer');
browser.openRefundIssue('WH');
assert(drawer.includes('data-submit-refund-issue="WH"'));
let click, submitted;
browser.byId = id => id === 'action-drawer' ? {addEventListener:(event,handler)=>{click=handler;}} : {value:'Bank reference missing'};
browser.persistOrderAction = async (no,action,body)=>{submitted=[no,action,body.reason];return true;};
browser.closeDrawer = browser.renderRole = browser.toast = ()=>{};
const listener=app.lastIndexOf('byId("action-drawer").addEventListener("click"',app.indexOf('e.target.closest("[data-complete-refund]")'));
assert(listener>=0);
vm.runInContext(app.slice(listener,app.indexOf('\n});',listener)+4),browser);
const event={target:{closest:selector=>selector==='[data-submit-refund-issue]' ? {dataset:{submitRefundIssue:'WH'}} : null}};
Promise.resolve(click(event)).then(()=>{
  assert.deepEqual(submitted,['WH','report_refund_issue','Bank reference missing']);
  console.log('PASS warehouse and COD amounts, refund issue submission, receipts and finance queue');
}).catch(error=>{console.error(error);process.exitCode=1;});
