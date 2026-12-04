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
use('orderFulfillmentRoute','fulfillmentSourceLabel');
use('isPartiallyShipped','orderStatusLegend');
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
summary({guaranteeStatus:'已担保',guaranteeAmount:15},'待核实代收 $60.00');
summary({settlementStatus:'无需返款',creditDebt:3.5},'待冲抵授信 $3.50');
summary({settlementStatus:'待补差额',paymentDue:2.4},'待补差额 $2.40');
use('orderGroups','nextPurchaseBatch');
use('outstandingCredit','reconcileCreditDebt');
browser.db.orders=[
  {...sku,orderNo:'HELD',distributor:'Buyer',orderReviewStatus:'已确认',creditDebt:15,guaranteeStatus:'已担保'},
  {...sku,orderNo:'DEBT',distributor:'Buyer',orderReviewStatus:'已确认',creditDebt:3.5,guaranteeStatus:'已释放'},
];
assert.equal(browser.outstandingCredit('Buyer'),18.5);
assert.equal(browser.outstandingCredit('Buyer',{includeShippingGuarantees:false}),3.5);
browser.db.orders=[sku];
const funded={...sku,orderNo:'BENEFICIARY',codShortfallBalanceSources:[{orderNo:'WH',amount:6.5}]};
const sourceHtml=browser.codFundingDetail({...sku,balanceAppliedOut:6.5},[funded]);
assert(sourceHtml.includes('data-funding-order="BENEFICIARY"'));
assert(browser.codFundingDetail(funded,[sku]).includes('data-funding-order="WH"'));
use('financeReceiptPanel','financeReceiptsPage');
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),browser);
browser.financeGroups=()=>[[{...sku,financeReconciled:true,guaranteeStatus:'已担保'}]];
browser.financialRows=()=>[{orderNo:'WH',receivable:16.5,settled:0,remaining:16.5,receiptsComplete:false}];
browser.table=(_headers,rows)=>rows.flat().join(' ');
browser.panel=(_title,_desc,html)=>html;
browser.proofActions=()=>'';
const notYetPaid=browser.financeReceiptPanel();
assert(notYetPaid.includes('待核实代收') && !notYetPaid.includes('data-reconcile='));
browser.financeGroups=()=>[[{...sku,supplementReference:'TOP-UP'}]];
browser.financialRows=()=>[{orderNo:'WH',receivable:16.4,cashReceived:10.4,balanceSettled:6,settled:16.4,remaining:0,receiptsComplete:true}];
const ready=browser.financeReceiptPanel();
for(const part of ['$10.40','$6.00','TOP-UP','data-reconcile="WH"'])assert(ready.includes(part));
browser.financeGroups=()=>[[{...sku,cancellationStatus:'待运营审核'}]];
assert(!browser.financeReceiptPanel().includes('data-reconcile='));
const cancellationFunding={cash:10.4,supplement:2.4,restored:6,appliedOut:0,creditRefund:0,priorRefund:0,
  refund:10.4,guaranteeCreditReleased:0,debtVoided:0,allocations:[{orderNo:'SOURCE',shortfall:true,amount:6}],convertedSources:[]};
const target={...sku,orderNo:'TARGET',cancellationStatus:'待退款',cancellationFunding,cancellationRefundAmount:10.4,
  collectionAmount:8,codShortfallPaid:2.4,paymentReview:'approved',paymentMethod:'PayPal',paymentReference:'ORIGINAL-IN',
  supplementMethod:'Bank Transfer',supplementReference:'EXTRA-IN',
  cancellationRestoredBalance:6,cancellationRefundedAmount:4,cancellationRefunds:[{method:'Bank',amount:4,reference:'OUT-1',voucher:'out1.pdf'}]};
browser.financeGroups=(_filter,cancelled)=>cancelled ? [[target]] : [];
const partialCancel=browser.financeCancellationPanel();
assert(partialCancel.includes('$6.40') && !partialCancel.includes('data-finance-cancel='));
target.cancellationStatus='已退款';target.cancellationRefundedAmount=10.4;
target.cancellationRefunds.push({method:'Bank',amount:6.4,reference:'OUT-2',voucher:'out2.pdf'});
assert(browser.financeCancellationPanel().includes('data-finance-cancel="TARGET"'));
browser.db.orders=[target,{...sku,orderNo:'OTHER',refundReference:' out-1 '}];
const conflict=browser.financeCancellationPanel();
assert(conflict.includes('退款流水重复') && !conflict.includes('data-finance-cancel="TARGET"'));
const receiptDetail=browser.cancellationRefundDetail(target);
for (const field of ['原收款流水','$8.00','ORIGINAL-IN','$2.40','EXTRA-IN','退款凭证','OUT-2']) assert(receiptDetail.includes(field));
browser.db.orders=[sku];
assert(browser.cancellationRefundDetail(target).includes('data-funding-order="SOURCE"'));
assert(browser.codFundingDetail({...sku,orderNo:'SOURCE'},[target]).includes('data-funding-order="TARGET"'));
const bothReviews=browser.cancellationRefundDetail({...target,financeReconciled:true,financeReconciledAt:'before-cancel',
  financeCancellationReconciled:true,financeCancellationReconciledAt:'after-refund'});
assert(bothReviews.includes('原收款已对账</span><strong>before-cancel'));
assert(bothReviews.includes('取消退款已对账</span><strong>after-refund'));
const convertedTarget={...target,cancellationFunding:{allocations:[],convertedSources:[{orderNo:'SOURCE',amount:6.5}]}};
const convertedHistory=browser.codFundingDetail({...sku,orderNo:'SOURCE'},[convertedTarget]);
assert(convertedHistory.includes('转入关联单现金退款') && convertedHistory.includes('data-funding-order="TARGET"') && convertedHistory.includes('$6.50'));
const history=browser.cancellationRefundDetail({cancellationRefundAmount:20,cancellationRefundedAmount:7,
  cancellationRefunds:[{amount:7,reference:'REF-1',voucher:'voucher.pdf',method:'PayPal',note:'First payment'}]});
for(const expected of ['累计已退</span><strong>$7.00','待退余额</span><strong>$13.00','REF-1','voucher.pdf'])assert(history.includes(expected));
assert.equal(browser.logisticsBadge({fulfillmentStatus:'待采购',paymentStatus:'已付款'}),'待补货');
assert.equal(browser.logisticsBadge({orderReviewStatus:'已确认',fulfillmentStatus:'待采购',paymentStatus:'已付款'}),'待分配履约供应商');
const waiting={fulfillmentStatus:'待采购',paymentStatus:'已付款'};
assert.equal(browser.logisticsBadge(waiting,[waiting,{trackingNo:'SECOND-PARCEL'}]),'部分发货');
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
