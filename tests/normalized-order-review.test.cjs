const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
require('./helpers/sku-owner.cjs')(db,'A');
const base={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',account:'buyer',name:'Buyer',status:'正常',visibleCategories:['A'],allowCod:true,codLimit:1000,codOutstandingLimit:1000,allowedCollectionMethods:['PayPal']}],systemUsers:[],purchases:[{sku:'A1',qty:100,price:3,status:'已入库'}],auditLogs:[],orders:[],collectionMethodConfig:{PayPal:{rate:0,fixed:0}}};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(base),'now','test');
db.exec(fs.readFileSync('drizzle/0022_normalized_orders.sql','utf8'));db.exec(fs.readFileSync('drizzle/0023_remove_order_compatibility_copy.sql','utf8'));
const env={FILES:{head:async()=>({})},DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Date,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),c);vm.runInContext(fs.readFileSync('worker/suppliers.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const user={role:'distributor',username:'buyer',distributorId:'C'},ops={role:'operations',username:'ops'},get=()=>JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
const order={date:'2026-11-08',recipientName:'Test',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US',cod:false,items:[{sku:'A1',qty:2}]};
async function create(n,cod=false,amount=25){const requestId='request-test-0000'+n;const body={requestId,order:{...order,cod,...(cod?{collectionMethod:'PayPal',collectionAmount:30}:{})},payment:{amount,method:'Bank Transfer',reference:'REF'+n,proof:{key:`payment-proofs/C/draft-${requestId}/file.pdf`,name:'file.pdf'}}};body.payment.proofs=[body.payment.proof,{...body.payment.proof,key:body.payment.proof.key.replace('file.pdf','second.png'),name:'second.png'}];const r=await c.performOrderCollectionAction(env,user,'create',body);assert(r.ok,JSON.stringify(r));const repeat=await c.performOrderCollectionAction(env,user,'create',body);assert.equal(repeat.orderNos[0],r.orderNos[0]);return r.orderNos[0];}
(async()=>{
let no=await create(1);let head=get().orders.find(x=>x.orderNo===no);assert.equal(head.paymentProofs.length,2);assert.equal(head.paymentProofs[1].name,'second.png');assert.equal(head.paymentStatus,'审核中');assert.equal(head.orderReviewStatus,'待运营审核');assert.equal(head.fulfillmentStatus,'待审核');
assert.equal((await c.performOrderAction(env,ops,no,'payment_review',{approved:true,paid:25})).status,409);
let r=await c.performOrderAction(env,ops,no,'review_order',{source:'warehouse',approved:true,operation:2,logistics:3,confirmPayment:true,paid:25});assert(r.ok,JSON.stringify(r));head=get().orders.find(x=>x.orderNo===no);assert.equal(head.paymentStatus,'已付款');assert.equal(head.paymentDue,0);assert.equal(head.creditDebt,0);assert.equal(head.refundBalanceUsed,0);assert.equal(db.prepare("SELECT count(*) n FROM order_events WHERE order_no=? AND action='payment_review'").get(no).n,1);
assert.equal((await c.performOrderAction(env,ops,no,'review_order',{source:'warehouse',approved:true,operation:2,logistics:3,confirmPayment:true,paid:25})).status,409);
no=await create(2);r=await c.performOrderAction(env,ops,no,'review_order',{source:'warehouse',approved:true,operation:2,logistics:8,confirmPayment:true,paid:25});assert(r.ok,JSON.stringify(r));head=get().orders.find(x=>x.orderNo===no);assert.equal(head.paymentStatus,'付款异常');assert.equal(head.paymentDifference,-5);assert.notEqual(head.fulfillmentStatus,'已锁库');
no=await create(3);r=await c.performOrderAction(env,ops,no,'review_order',{source:'warehouse',approved:true,operation:2,logistics:3});assert(r.ok);assert.equal(get().orders.find(x=>x.orderNo===no).paymentStatus,'审核中');
no=await create(4,true,30);r=await c.performOrderAction(env,ops,no,'review_order',{source:'warehouse',approved:true,operation:2,logistics:3,confirmPayment:true,paid:30});assert(r.ok,JSON.stringify(r));assert.equal(get().orders.find(x=>x.orderNo===no).refundAmount,5);
const invalid=await c.incomingPaymentProof(env,user,{amount:20,method:'Bank',reference:'X',proof:{key:'payment-proofs/OTHER/draft-request-test-00005/a'}},false,'request-test-00005',get());assert.equal(invalid.status,422);
// Overpayment also holds fulfillment; missing proof preserves the original balance settlement policy.
no=await create(6,false,35);r=await c.performOrderAction(env,ops,no,'review_order',{source:'warehouse',approved:true,operation:2,logistics:3,confirmPayment:true,paid:35});assert(r.ok);head=get().orders.find(x=>x.orderNo===no);assert.equal(head.paymentDifference,10);assert.equal(head.paymentStatus,'付款异常');
let plain=await c.performOrderCollectionAction(env,user,'create',{requestId:'request-plain-0001',order});assert(plain.ok,JSON.stringify(plain));r=await c.performOrderAction(env,ops,plain.orderNos[0],'review_order',{source:'warehouse',approved:true,operation:2,logistics:3});assert(r.ok);assert.equal(get().orders.find(x=>x.orderNo===plain.orderNos[0]).paymentStatus,'待付款');assert.equal(get().orders.find(x=>x.orderNo===plain.orderNos[0]).paymentDue,20);assert.equal(get().orders.find(x=>x.orderNo===plain.orderNos[0]).creditDebt,0);assert.equal(get().orders.find(x=>x.orderNo===plain.orderNos[0]).fulfillmentStatus,'待锁库');
// Balance may cover only the unpaid part when the distributor explicitly selected it.
const balanceOrder=await create(7,false,20);let data=get();data.orders.find(x=>x.orderNo===balanceOrder).paymentUseBalance=true;data.orders.push({...data.orders.find(x=>x.cod),orderNo:'BALANCE-SOURCE',collectionAmount:100,paidAmount:100,refundAmount:75,refundBalanceUsed:0,balanceAppliedOut:0,refundSettledByBalance:false,settlementStatus:'待返款',refundStatus:'待返款'});db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(data));
r=await c.performOrderAction(env,ops,balanceOrder,'review_order',{source:'warehouse',approved:true,operation:2,logistics:3,confirmPayment:true,paid:20});assert(r.ok,JSON.stringify(r));head=get().orders.find(x=>x.orderNo===balanceOrder);assert.equal(head.refundBalanceUsed,5);assert.equal(head.creditDebt,0);assert.equal(head.paymentStatus,'已付款');
const pp={amount:20,method:'Bank',reference:'unique-new',proofs:[{key:'payment-proofs/C/draft-request-test-0099/first.pdf'},{key:'payment-proofs/OTHER/draft-request-test-0099/second.pdf'}]};
assert.equal((await c.incomingPaymentProof(env,user,pp,false,'request-test-0099',get())).status,422,'Every attachment must belong to the current distributor and draft');
pp.proofs=[pp.proofs[0],pp.proofs[0]];assert.equal((await c.incomingPaymentProof(env,user,pp,false,'request-test-0099',get())).status,422,'Reject duplicate keys');
pp.proofs=Array.from({length:11},(_,i)=>({key:`payment-proofs/C/draft-request-test-0099/${i}`}));assert.equal((await c.incomingPaymentProof(env,user,pp,false,'request-test-0099',get())).status,422,'Bound attachment count');
// COD shortfalls consume available returns before a top-up or a credit decision.
const codFixture = {
  orderNo:'COD-LEGACY',distributor:'Buyer',orderReviewStatus:'已确认',orderStatus:'已确认',
  cod:true,collectionMethod:'PayPal',collectionAmount:74.8,feeRate:5,fixedFee:0.3,
  sku:'A1',qty:1,distributorPrice:23.532,operationFeeSnapshot:35,logisticsFeeSnapshot:20,
  paidAmount:74.8,paymentProofKey:'verified.pdf',paymentStatus:'待补差额',
  paymentReview:'cod_verified',codShortfall:7.77,codShortfallMode:'topup',
  settlementStatus:'待补差额',fulfillmentStatus:'待锁库',
};
const pendingFixture={...codFixture,orderNo:'COD-PARTIAL',paymentStatus:'审核中',paymentReview:'',codShortfall:0};
const returns={...codFixture,orderNo:'COD-RETURN',collectionAmount:90,feeRate:0,fixedFee:0,
  paymentStatus:'已付款',settlementStatus:'待返款',fulfillmentStatus:'已锁库',
  codShortfall:0,codShortfallMode:'',refundAmount:11.47};
const current=get();
current.orders=[codFixture,pendingFixture,returns,{...returns,orderNo:'OTHER-RETURN',distributor:'Other',collectionAmount:150}];
db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(current));
assert.equal((await c.performOrderAction(env,user,'COD-LEGACY','apply_cod_shortfall_balance',{})).status,403);
r=await c.performOrderAction(env,ops,'COD-LEGACY','apply_cod_shortfall_balance',{});
assert(r.ok,JSON.stringify(r));
head=get().orders.find(x=>x.orderNo==='COD-LEGACY');
assert.equal(head.paymentStatus,'已付款');
assert.equal(head.refundBalanceUsed,7.77);
assert.equal(head.paymentDue,0);
assert.equal(head.creditDebt,0);
assert.deepEqual(head.codShortfallBalanceSources,[{orderNo:'COD-RETURN',amount:7.77}]);
assert.equal((await c.performOrderAction(env,ops,'COD-LEGACY','apply_cod_shortfall_balance',{})).status,409);
db.exec("CREATE TRIGGER fail_offset BEFORE INSERT ON order_events WHEN NEW.order_no='COD-PARTIAL' BEGIN SELECT RAISE(ABORT,'test offset failure'); END");
await assert.rejects(()=>c.performOrderAction(env,ops,'COD-PARTIAL','payment_review',{approved:true,paid:74.8}));
assert.equal(get().orders.find(x=>x.orderNo==='COD-RETURN').balanceAppliedOut,7.77);
assert.equal(get().orders.find(x=>x.orderNo==='COD-PARTIAL').paymentStatus,'审核中');
db.exec('DROP TRIGGER fail_offset');
r=await c.performOrderAction(env,ops,'COD-PARTIAL','payment_review',{approved:true,paid:74.8});
assert(r.ok,JSON.stringify(r));
head=get().orders.find(x=>x.orderNo==='COD-PARTIAL');
assert.equal(head.paymentStatus,'待补差额');
assert.equal(head.refundBalanceUsed,3.70);
assert.equal(head.paymentDue,4.07);
assert.equal(get().orders.find(x=>x.orderNo==='OTHER-RETURN').balanceAppliedOut,undefined);
assert.equal((await c.performOrderAction(env,ops,'COD-PARTIAL','apply_cod_shortfall_balance',{})).status,409);
r=await c.performOrderAction(env,user,'COD-PARTIAL','submit_supplement',{
  amount:4.07,method:'Bank Transfer',reference:'TOPUP-PARTIAL',
  proof:{key:'payment-proofs/C/COD-PARTIAL/topup.pdf'},
});
assert(r.ok,JSON.stringify(r));
r=await c.performOrderAction(env,ops,'COD-PARTIAL','payment_review',{approved:true,paid:4.07,paymentReference:'TOPUP-PARTIAL'});
assert(r.ok,JSON.stringify(r));
assert.equal(get().orders.find(x=>x.orderNo==='COD-PARTIAL').codShortfallPaid,4.07);
r=await c.performOrderAction(env,user,'COD-LEGACY','request_cancel',{reason:'test cancellation'});
assert(r.ok,JSON.stringify(r));
r=await c.performOrderAction(env,ops,'COD-LEGACY','decide_cancel',{approved:true});
assert(r.ok,JSON.stringify(r));
assert.equal(get().orders.find(x=>x.orderNo==='COD-RETURN').balanceAppliedOut,3.70);
assert.equal(get().orders.find(x=>x.orderNo==='COD-LEGACY').cancellationRefundAmount,74.80);
const credit=get();
credit.customers[0].codShortfallCreditLimit=5;
credit.orders.push({...pendingFixture,orderNo:'COD-CREDIT',paymentReference:'COD-CREDIT-REF'});
db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(credit));
r=await c.performOrderAction(env,ops,'COD-CREDIT','payment_review',{approved:true,paid:74.8,mode:'credit',note:'test credit'});
assert(r.ok,JSON.stringify(r));
head=get().orders.find(x=>x.orderNo==='COD-CREDIT');
assert.equal(head.refundBalanceUsed,7.77);
assert.equal(head.creditDebt,0);
assert.equal(head.paymentStatus,'已付款');
console.log('PASS COD shortfall full and partial offsets, cross-account isolation, top-up, credit selection, cancellation and atomic rollback');
// Legacy cancellations stored one transfer and marked a partially paid refund as closed.
const history=get();
const legacyRefund={...history.orders.find(x=>x.orderNo==='COD-LEGACY'),orderNo:'CN-OLD',cancellationStatus:'已退款',
  cancellationRefundAmount:20,cancellationRefundedAmount:7,cancellationRefundReference:'CN-OLD-1',
  cancellationRefundMethod:'PayPal',cancellationRefundVoucher:'old.pdf',cancellationRefundNote:'First payment',
  paymentStatus:'已退款',settlementStatus:'无需返款',orderStatus:'已取消',status:'已取消'};
history.orders.push(legacyRefund);
db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(history));
const legacyView=c.publicState(get(),ops).orders.find(x=>x.orderNo==='CN-OLD');
assert.equal(legacyView.cancellationStatus,'待退款');
const lastTransfer={amount:13,reference:'CN-OLD-2',method:'PayPal',voucher:'last.pdf',note:'Remaining refund'};
db.exec("CREATE TRIGGER fail_refund BEFORE INSERT ON order_events WHEN NEW.order_no='CN-OLD' BEGIN SELECT RAISE(ABORT,'test refund failure'); END");
await assert.rejects(()=>c.performOrderAction(env,ops,'CN-OLD','cancel_refund',lastTransfer));
assert.equal(get().orders.find(x=>x.orderNo==='CN-OLD').cancellationRefundedAmount,7);
db.exec('DROP TRIGGER fail_refund');
r=await c.performOrderAction(env,ops,'CN-OLD','cancel_refund',lastTransfer);
assert(r.ok,JSON.stringify(r));
const settled=get().orders.find(x=>x.orderNo==='CN-OLD');
assert.deepEqual(settled.cancellationRefunds.map(p=>p.reference),['CN-OLD-1','CN-OLD-2']);
assert.deepEqual([settled.cancellationStatus,settled.cancellationRefundedAmount],['已退款',20]);
// An event write failure must roll back the entire create, including attached proof.
const prior=get().orders.length;db.exec("CREATE TRIGGER fail_creation BEFORE INSERT ON order_events WHEN NEW.action='create_order' BEGIN SELECT RAISE(ABORT,'test failure'); END");await assert.rejects(()=>create(5));assert.equal(get().orders.length,prior);
console.log('PASS combined create/proof atomicity, owner scope, retry idempotency, order-before-payment gate, combined payment/FX lock, no double balance debit, mismatched amount holds shipment, deferred review, COD refund and rollback');
})().catch(e=>{console.error(e);process.exitCode=1});
