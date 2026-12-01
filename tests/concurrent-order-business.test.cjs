const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
require('./helpers/sku-owner.cjs')(db,'A',{sku:'A1',unitCents:300});
const base={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',account:'buyer',name:'Buyer',status:'正常',visibleCategories:['A'],allowCod:true,codLimit:1000,codOutstandingLimit:1000,allowedCollectionMethods:['PayPal']}],systemUsers:[],purchases:[{sku:'A1',qty:100,price:3,status:'已入库'}],auditLogs:[],orders:[],collectionMethodConfig:{PayPal:{rate:0,fixed:0}}};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(base),'now','test');
db.exec(fs.readFileSync('drizzle/0022_normalized_orders.sql','utf8'));db.exec(fs.readFileSync('drizzle/0023_remove_order_compatibility_copy.sql','utf8'));
const env={FILES:{head:async()=>({})},DB:{prepare(sql){return {sql,args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push({meta:{changes:db.prepare(s.sql).run(...s.args).changes}});db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Date,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const user={role:'distributor',username:'buyer',distributorId:'C'},ops={role:'operations',username:'ops'},get=()=>JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
const order={date:'2026-11-08',recipientName:'Test',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US',cod:false,items:[{sku:'A1',qty:2}]};
async function create(n,cod=false,amount=25){const requestId='request-test-0000'+n;const body={requestId,order:{...order,cod,...(cod?{collectionMethod:'PayPal',collectionAmount:30}:{})},payment:{amount,method:'Bank Transfer',reference:'REF'+n,proof:{key:`payment-proofs/C/draft-${requestId}/file.pdf`,name:'file.pdf'}}};body.payment.proofs=[body.payment.proof,{...body.payment.proof,key:body.payment.proof.key.replace('file.pdf','second.png'),name:'second.png'}];const r=await c.performOrderCollectionAction(env,user,'create',body);assert(r.ok,JSON.stringify(r));const repeat=await c.performOrderCollectionAction(env,user,'create',body);assert.equal(repeat.orderNos[0],r.orderNos[0]);return r.orderNos[0];}
(async()=>{
// Independent simultaneous submissions, including an identical retry.
let data=get();data.customers.push({...data.customers[0],id:'C2',name:'Buyer2',account:'buyer2'});data.purchases[0].qty=1;db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(data));
const body=n=>({requestId:'parallel-request-000'+n,order:{...order,items:[{sku:'A1',qty:1}]},payment:{amount:10,method:'Bank',reference:'CONCURRENT-'+n,proof:{key:`payment-proofs/${n===2?'C2':'C'}/draft-parallel-request-000${n}/proof.pdf`,name:'proof.pdf'}}});
const submitted=await Promise.all([c.performOrderCollectionAction(env,user,'create',body(1)),c.performOrderCollectionAction(env,{...user,username:'buyer2',distributorId:'C2'},'create',body(2)),c.performOrderCollectionAction(env,user,'create',body(1))]);
assert(submitted.every(r=>r.ok),JSON.stringify(submitted));assert.equal(submitted[0].orderNos[0],submitted[2].orderNos[0]);assert.equal(get().orders.length,2);
const nos=[submitted[0].orderNos[0],submitted[1].orderNos[0]];
const approvals=await Promise.all(nos.map(no=>c.performOrderAction(env,ops,no,'review_order',{approved:true,operation:0,logistics:0,confirmPayment:true,paid:10})));
assert(approvals.every(r=>r.ok),JSON.stringify(approvals));
assert.equal(c.serverInventory(get()).A1.available,1,'Approval must not debit the old warehouse');
assert.equal(db.prepare("SELECT count(*) n FROM supplier_tasks WHERE status='待接单'").get().n,2);
// A different distributor cannot mutate another distributor's order.
const foreign=await c.performOrderAction(env,{...user,distributorId:'OTHER'},nos[0],'request_cancel',{reason:'foreign'});assert(!foreign.ok);
// Import request replay returns existing order numbers, including after the response was lost.
const imported={requestId:'parallel-import-0001',lines:[{...order,sku:'A1',qty:1,orderRef:'IMPORT-1'}]};
const first=await c.performOrderCollectionAction(env,user,'import',imported),second=await c.performOrderCollectionAction(env,user,'import',imported);assert(first.ok,JSON.stringify(first));assert(second.ok);assert.deepEqual(first.orderNos,second.orderNos);
// Review and cancellation share transactional versions and must not create invalid order states.
const extra=await c.performOrderCollectionAction(env,user,'create',body(3));assert(extra.ok);
await Promise.all([c.performOrderAction(env,ops,extra.orderNos[0],'review_order',{approved:true,operation:0,logistics:0,confirmPayment:true,paid:10}),c.performOrderAction(env,user,extra.orderNos[0],'request_cancel',{reason:'customer changed mind'})]);
assert.equal(c.validateOrderStateMachine(get()).length,0);assert(c.serverInventory(get()).A1.available>=0);
// Two independent reviews compete for the same distributor's verified USD 44.
const funds = get();
funds.purchases[0].qty = 100;
const credit = {
  recipientName: order.recipientName, address1: order.address1, city: order.city,
  state: order.state, postalCode: order.postalCode, country: order.country,
  orderNo: 'SOURCE-44', distributor: 'Buyer', date: order.date, sku: 'A1', qty: 1,
  distributorPrice: 30, cod: true, collectionMethod:'PayPal', collectionAmount: 74, feeRate: 0, fixedFee: 0,
  operationFeeSnapshot: 0, logisticsFeeSnapshot: 0, refundAmount: 44,
  orderReviewStatus: '已确认', paymentStatus: '已付款', paymentReview: 'cod_verified',
  fulfillmentStatus: '已签收', trackingNo:'TEST-DELIVERY', settlementStatus: '待返款',
};
funds.orders = [credit, {...credit, orderNo:'OTHER-SOURCE', distributor:'Buyer2', collectionAmount:110, refundAmount:80}];
db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(funds));
const targets = [];
for (const requestId of ['balance-review-0001', 'balance-review-0002']) {
  const created = await c.performOrderCollectionAction(env, user, 'create', {
    requestId, order: {...order, items: [{sku:'A1', qty:3}]},
  });
  assert.ok(created.ok, JSON.stringify(created));
  targets.push(created.orderNos[0]);
}
const review = no => c.performOrderAction(env, ops, no, 'review_order', {approved:true, operation:0, logistics:0});
const settled = await Promise.all(targets.map(review));
assert.ok(settled.every(r => r.ok), JSON.stringify(settled));
const snapshot = get();
const bills = snapshot.orders.filter(x => targets.includes(x.orderNo));
assert.deepEqual(bills.map(x => x.refundBalanceUsed).sort((a,b) => a-b), [14,30]);
for (const bill of bills) {
  assert.equal(bill.refundBalanceUsed + bill.paymentDue, 30);
  assert.equal(bill.paymentStatus, bill.paymentDue ? '待付款' : '已付款');
}
assert.equal(snapshot.orders.find(x => x.orderNo === credit.orderNo).balanceAppliedOut, 44);
assert.equal(c.serverRefundableBalance(snapshot,'Buyer'), 0);
assert.equal(c.serverRefundableBalance(snapshot,'Buyer2'), 80);
assert.equal((await review(targets[0])).status, 409);
assert.deepEqual(get().orders, snapshot.orders, 'Replaying a review must not move the balance twice');
console.log('PASS parallel creation/retry, last-unit review, distributor isolation, import replay, review/cancel race and nonnegative inventory');
})().catch(e=>{console.error(e);process.exitCode=1});
