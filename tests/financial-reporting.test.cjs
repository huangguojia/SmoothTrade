const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const ctx=vm.createContext({console,Date,structuredClone});
vm.runInContext(fs.readFileSync('shared/finance.js','utf8')+'\nthis.F=FinancialReporting;',ctx);
const base={orderNo:'A',distributor:'Client',date:'2026-10-01',sku:'S',qty:2,distributorPrice:100,salePrice:999,operationFeeSnapshot:35,logisticsFeeSnapshot:20,shipping:55,orderReviewStatus:'已确认',paymentStatus:'已付款',paymentReview:'balance_credit',refundBalanceUsed:255,creditDebt:0};
const state={orders:[base],skus:[{sku:'S',channel1:30,currency:'USD'}],purchases:[{sku:'S',date:'2026-09-01',qty:10,price:30,status:'已入库',internationalFreight:900},{sku:'S',date:'2026-11-01',qty:10,price:500,status:'已入库'}]};
const original=JSON.stringify(state);let r=ctx.F.records(state)[0];
const supplierCosts=[['A',12.72,1272],['B',30.528,3053],['C',40.704,4070],['D',18.444,1844]].map(([sku,unit,totalCents])=>
  ({...base,sku,qty:1,refundBalanceUsed:455,purchasePriceSource:'supplier_purchase_price_locked',purchasePriceSnapshot:unit,supplierPurchaseSnapshot:{currency:'USD',totalCents}}));
assert.equal(ctx.F.records({...state,orders:supplierCosts})[0].productCost,102.39);
assert.equal(r.receivable,255);assert.equal(r.productCost,60);assert.equal(r.logistics,20);assert.equal(r.remaining,0);assert.equal(r.profit,175);assert.equal(JSON.stringify(state),original);
for(const patch of [{orderReviewStatus:'待审核'},{orderReviewStatus:'审核驳回'},{cancellationStatus:'已取消'},{cancellationStatus:'待退款'},{fulfillmentStatus:'已取消'}]) {
 const row=ctx.F.records({...state,orders:[{...base,...patch}]});assert.equal(ctx.F.totals(row).receivable,0);assert.equal(ctx.F.totals(row).totalCost,0);
}
r=ctx.F.records({...state,orders:[{...base,cod:true,collectionAmount:300,feeRate:2,fixedFee:2,paymentReview:'approved',refundBalanceUsed:0}]})[0];
assert.equal(r.fees,8);assert.equal(r.receivable,263);assert.equal(r.settled,263);assert.equal(r.totalCost,88);assert.equal(r.profit,175);
r=ctx.F.records({...state,orders:[{...base,cod:true,collectionAmount:300,feeRate:2,fixedFee:2,paymentReview:'guaranteed_credit',guaranteeStatus:'已担保',settlementStatus:'代收待到账',refundBalanceUsed:0}]})[0];assert.equal(r.settled,0);assert.equal(r.remaining,263);assert.equal(r.codCollected,0);
r=ctx.F.records({...state,orders:[{...base,cod:true,collectionAmount:200,feeRate:2,paymentReview:'approved_credit',codShortfallPaid:10,refundBalanceUsed:20}]})[0];assert.equal(r.remaining,29);
r=ctx.F.records({...state,orders:[{...base,shippingCost:27}]})[0];assert.equal(r.logistics,27);
r=ctx.F.records({...state,orders:[{...base,logisticsFeeSnapshot:0}]})[0];assert.equal(r.logistics,0);
r=ctx.F.records({...state,orders:[{...base,shipping:undefined,logisticsFeeSnapshot:undefined}]})[0];assert.equal(r.logistics,20);assert.equal(r.logisticsSource,'default_20');
r=ctx.F.records({...state,skus:[],purchases:[]})[0];assert.equal(r.profit,null);assert.equal(ctx.F.totals([r]).profit,null);
r=ctx.F.records({...state,orders:[{...base,refundBalanceUsed:355},{...base,sku:'S',qty:1,operationFeeSnapshot:0,logisticsFeeSnapshot:0,shipping:0}]})[0];assert.equal(r.logistics,20);assert.equal(r.productCost,90);assert.equal(r.receivable,355);
// Catalog cost must work without inbound stock and supersede legacy batch snapshots.
for(const patch of [{purchaseCostLocked:true,purchasePriceSnapshot:null},{purchasePriceSnapshot:999,purchasePriceSource:'approval_fx_weighted'}]){
 r=ctx.F.records({...state,purchases:[],orders:[{...base,...patch}]})[0];assert.equal(r.productCost,60);assert.equal(r.incomplete,false);
}
r=ctx.F.records({...state,orders:[{...base,purchasePriceSnapshot:12,purchasePriceSource:'sku_purchase_price_locked'}]})[0];assert.equal(r.productCost,24);
r=ctx.F.records({...state,skus:[{sku:'S',currency:'CNY',channel1:35}],orders:[{...base,fxQuote:{quote:'CNY',rate:7}}]})[0];assert.equal(r.productCost,10);
r=ctx.F.records({...state,skus:[{sku:'S',currency:'CNY',channel1:35}]})[0];assert.equal(r.incomplete,true);assert.equal(r.profit,null);
r=ctx.F.records({...state,skus:[{sku:'S',currency:'USD',channel1:0}]})[0];assert.equal(r.productCost,0);assert.equal(r.incomplete,false);
// A previous cash transfer and value forwarded to another order are each deducted once, even during a refund dispute.
const returnedCash={orderNo:'CASH',distributor:'Client',cod:true,collectionAmount:30,paymentReview:'approved',
  settlementStatus:'返款异常',actualRefundAmount:7,balanceAppliedOut:5};
assert.equal(ctx.F.cancellationPlan([],returnedCash).refund,18);
const debtor={orderNo:'TARGET',distributor:'Client',cod:true,collectionAmount:10,paymentReview:'approved',refundBalanceUsed:6.5,
  codShortfallBalanceSources:[{orderNo:'SRC',amount:6.5}]};
const closedSource={orderNo:'SRC',distributor:'Client',cod:true,cancellationStatus:'已退款',balanceAppliedOut:6.5,codShortfallBalanceAppliedOut:6.5,cancellationAppliedOut:4};
let plan=ctx.F.cancellationPlan([closedSource],debtor);
assert.deepEqual([plan.creditRefund,plan.unresolved,plan.refund],[4,2.5,14]);
plan=ctx.F.cancellationPlan([{...closedSource,distributor:'Different buyer'}],debtor);
assert.deepEqual([plan.creditRefund,plan.unresolved,plan.refund],[0,6.5,10]);
plan=ctx.F.cancellationPlan([], {...debtor,refundBalanceUsed:0,guaranteeRefundCredit:5,guaranteeConvertedSources:[{orderNo:'UNKNOWN',amount:5}]});
assert.deepEqual([plan.creditRefund,plan.unresolved,plan.refund],[0,5,10]);
const paid={...returnedCash,cancellationStatus:'已退款',cancellationAppliedOut:5,cancellationRefundAmount:18,cancellationRefundedAmount:18};
const transfer={amount:18,method:'Bank',reference:'REF-1',voucher:'out.pdf'};
assert.equal(ctx.F.cancellationLedger({...paid,cancellationRefunds:[transfer]}).status,'待对账');
for(const change of [{amount:17.999},{reference:' '},{method:' '},{voucher:''}]) {
  assert.equal(ctx.F.cancellationLedger({...paid,cancellationRefunds:[{...transfer,...change}]}).status,'待核对');
}
// Repeated header fields on SKU lines and the last-refund alias describe one transfer.
const header={...paid,cancellationRefundReference:'REF-1',cancellationRefunds:[transfer]};
const multi=ctx.F.cancellationContext([header,{...header,sku:'SECOND'}]);
assert(!multi.issues.get(header.orderNo)?.has('退款流水重复'));
const reused=ctx.F.cancellationContext([{...header,refundReference:' ref-1 '}]);
assert(reused.issues.get(header.orderNo).has('退款流水重复'));
const mismatchedAlias=ctx.F.cancellationContext([{...header,cancellationRefundReference:'ANOTHER'}]);
assert(mismatchedAlias.issues.get(header.orderNo).has('退款流水与登记记录不符'));
// Execute actual prepared SQL against SQLite, including repeated and stale rebuilds.
const worker=fs.readFileSync('worker/index.js','utf8');vm.runInContext(worker.slice(worker.indexOf('async function loadCancellationEvidence'),worker.indexOf('async function api(')),ctx);
ctx.orderMoney=n=>Math.round(n*100)/100;
const earlier={...transfer,reference:'OLD',amount:7}, later={...transfer,reference:'FINAL',amount:13};
const archived={cancellationRefundAmount:20,cancellationRefundedAmount:20,cancellationRefunds:[earlier,later]};
const audit=[{before_state:'{}',detail:'取消退款 7；OLD'},{before_state:'{"cancellationRefundedAmount":7}',detail:JSON.stringify({...later,totalPaid:20,remaining:0})}];
assert.equal(ctx.refundJournalMatches(archived,audit),true);
assert.equal(ctx.refundJournalMatches(archived,audit.slice(1)),true);
assert.equal(ctx.refundJournalMatches(archived,[audit[0],audit[0]]),false);
const calls=[];const env={DB:{prepare(sql){return {sql,params:[],bind(...p){this.params=p;return this},async first(){return null},async run(){calls.push([this.sql,this.params]);return {}}}},async batch(items){calls.push(...items.map(x=>[x.sql,x.params]));}}};
(async()=>{await ctx.syncFinancialRecords(env,{payload:JSON.stringify(state),version:2});await ctx.syncFinancialRecords(env,{payload:JSON.stringify({...state,orders:[{...base,logisticsFeeSnapshot:999}]}),version:1});
fs.writeFileSync(require('node:path').join(require('node:os').tmpdir(),'finance-sql-test.json'),JSON.stringify({schema:fs.readFileSync('drizzle/0004_financial_reporting.sql','utf8'),calls}));
console.log('PASS: unified costs, receivables, guarantees, fee pass-through, multi-SKU, void/review exclusions, cost provenance, no source mutations.');})().catch(e=>{console.error(e);process.exitCode=1});

const supplierLocked=ctx.F.records({...state,orders:[{...base,purchasePriceSnapshot:15/7,purchasePriceSource:'supplier_purchase_price_locked'}]})[0];assert.equal(supplierLocked.productCost,4.29);assert.equal(supplierLocked.sources[0].source,'supplier_purchase_price_locked');
