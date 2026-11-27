const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');const c=vm.createContext({});vm.runInContext(fs.readFileSync('shared/finance.js','utf8')+';this.F=FinancialReporting',c);
const unpaid={orderNo:'SO-261018-0007',distributor:'阿钰',orderReviewStatus:'已确认',paymentStatus:'待付款',settlementStatus:'待付款审核',sku:'S',qty:1,distributorPrice:47.06,operationFeeSnapshot:35,logisticsFeeSnapshot:20,cod:true,collectionAmount:100,feeRate:8.1,purchasePriceSnapshot:31,purchasePriceSource:'sku_purchase_price_locked'};
function get(o){return c.F.records({orders:[o]})[0]}
for(const patch of [{},{paymentStatus:'审核中'},{paymentStatus:'已付款',paymentReview:'guaranteed_credit',guaranteeStatus:'已担保',settlementStatus:'代收待到账'},{paymentStatus:'已付款',paymentReview:'approved_credit'}]){
 const r=get({...unpaid,...patch});assert.equal(r.costRecognized,false);assert.equal(r.totalCost,0);assert.equal(r.productCost,0);assert.equal(r.logistics,0);assert.equal(r.fees,0);assert.equal(r.profit,null);assert.equal(r.receivable,110.16);assert.equal(c.F.totals([r]).profit,0);
}
const missing=get({...unpaid,purchasePriceSnapshot:undefined});assert.equal(missing.incomplete,false);assert.equal(missing.sources.length,0);
const paid=get({...unpaid,orderNo:'PAID',paymentStatus:'已付款',paymentReview:'approved',codShortfallPaid:10.16});assert.equal(paid.totalCost,59.1);assert.equal(paid.profit,51.06);
const total=c.F.totals([get(unpaid),paid]);assert.equal(total.receivable,220.32);assert.equal(total.totalCost,59.1);assert.equal(total.profit,51.06);assert.equal(total.paidProducts,47.06);
const balance=get({...unpaid,cod:false,paymentStatus:'已付款',paymentReview:'balance_credit',refundBalanceUsed:102.06});assert.equal(balance.costRecognized,true);
console.log('PASS unpaid, under-review, partial payment, guaranteed shipment, missing cost exclusion, paid re-entry, funded balance offset and mixed totals');
