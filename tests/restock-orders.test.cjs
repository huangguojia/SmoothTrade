const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const base={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',account:'buyer',name:'Buyer',status:'正常',visibleCategories:['A'],allowCod:true,codLimit:1000,codOutstandingLimit:1000,allowedCollectionMethods:['PayPal']}],systemUsers:[],purchases:[{sku:'A1',qty:100,price:3,status:'已入库'}],auditLogs:[],orders:[],collectionMethodConfig:{PayPal:{rate:0,fixed:0}}};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(base),'now','test');
db.exec(fs.readFileSync('drizzle/0022_normalized_orders.sql','utf8'));db.exec(fs.readFileSync('drizzle/0023_remove_order_compatibility_copy.sql','utf8'));
const env={FILES:{head:async()=>({})},DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Date,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const user={role:'distributor',username:'buyer',distributorId:'C'},ops={role:'operations',username:'ops'},get=()=>JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
const order={date:'2026-11-08',recipientName:'Test',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US',cod:false,items:[{sku:'A1',qty:2}]};
async function create(n,cod=false,amount=25){const requestId='request-test-0000'+n;const body={requestId,order:{...order,cod,...(cod?{collectionMethod:'PayPal',collectionAmount:30}:{})},payment:{amount,method:'Bank Transfer',reference:'REF'+n,proof:{key:`payment-proofs/C/draft-${requestId}/file.pdf`,name:'file.pdf'}}};body.payment.proofs=[body.payment.proof,{...body.payment.proof,key:body.payment.proof.key.replace('file.pdf','second.png'),name:'second.png'}];const r=await c.performOrderCollectionAction(env,user,'create',body);assert(r.ok,JSON.stringify(r));const repeat=await c.performOrderCollectionAction(env,user,'create',body);assert.equal(repeat.orderNos[0],r.orderNos[0]);return r.orderNos[0];}

const h={orderReviewStatus:'已确认',fulfillmentStatus:'待采购',paymentStatus:'待付款',qty:1,sku:'A1'};
const state={...base,orders:[{...h,orderNo:'1'},{...h,sku:'B',orderNo:'1'},{...h,orderNo:'2',paymentStatus:'已付款'},{...h,orderNo:'3',paymentStatus:'已付款'}],purchases:[{sku:'A1',qty:1,status:'已入库'}]};
assert.deepEqual([...c.reconcileRestockedOrders(state)],['2']);assert.equal(state.orders[0].fulfillmentStatus,'待采购');assert.equal(state.orders[3].fulfillmentStatus,'待采购');
state.purchases.push({sku:'B',qty:1,status:'已入库'},{sku:'A1',qty:3,status:'已入库'});assert.deepEqual([...c.reconcileRestockedOrders(state)],['1','3']);assert.equal(state.orders[0].paymentStatus,'待付款');assert.equal(state.orders[1].fulfillmentStatus,'待锁库');assert.equal(c.reconcileRestockedOrders(state).length,0);

for(const mode of ['supplier','external']) {
  const other={...h,orderNo:'OUTSIDE',fulfillmentMode:mode,paymentStatus:'已付款'};
  assert.equal(c.reconcileRestockedOrders({...state,orders:[other]}).length,0);
  assert.equal(other.fulfillmentStatus,'待采购');
}
