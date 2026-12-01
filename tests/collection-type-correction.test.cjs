const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
require('./helpers/sku-owner.cjs')(db,'A',{sku:'A1',unitCents:300});
const base={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',account:'buyer',name:'Buyer',status:'正常',visibleCategories:['A'],allowCod:true,codLimit:1000,codOutstandingLimit:1000,allowedCollectionMethods:['PayPal']}],systemUsers:[],purchases:[{sku:'A1',qty:100,price:3,status:'已入库'}],auditLogs:[],orders:[],collectionMethodConfig:{PayPal:{rate:0,fixed:0}}};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(base),'now','test');
db.exec(fs.readFileSync('drizzle/0022_normalized_orders.sql','utf8'));db.exec(fs.readFileSync('drizzle/0023_remove_order_compatibility_copy.sql','utf8'));
const env={FILES:{head:async()=>({})},DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Date,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const user={role:'distributor',username:'buyer',distributorId:'C'},ops={role:'operations',username:'ops'},get=()=>JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
const order={date:'2026-11-08',recipientName:'Test',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US',cod:false,items:[{sku:'A1',qty:2}]};
async function create(n,cod=false,amount=25){const requestId='request-test-0000'+n;const body={requestId,order:{...order,cod,...(cod?{collectionMethod:'PayPal',collectionAmount:30}:{})},payment:{amount,method:'Bank Transfer',reference:'REF'+n,proof:{key:`payment-proofs/C/draft-${requestId}/file.pdf`,name:'file.pdf'}}};body.payment.proofs=[body.payment.proof,{...body.payment.proof,key:body.payment.proof.key.replace('file.pdf','second.png'),name:'second.png'}];const r=await c.performOrderCollectionAction(env,user,'create',body);assert(r.ok,JSON.stringify(r));const repeat=await c.performOrderCollectionAction(env,user,'create',body);assert.equal(repeat.orderNos[0],r.orderNos[0]);return r.orderNos[0];}
(async()=>{
let no=await create(31,false,449);let state=get();state.customers[0].allowedCollectionMethods.push('Zelle');state.collectionMethodConfig.Zelle={rate:5,fixed:.3};db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));
const body={cod:true,collectionMethod:'Zelle',collectionAmount:449,reason:'Owner correction'};
assert.equal((await c.performOrderAction(env,user,no,'correct_collection',body)).status,403);
assert.equal((await c.performOrderAction(env,ops,no,'correct_collection',{...body,reason:''})).status,422);
assert.equal((await c.performOrderAction(env,ops,no,'correct_collection',{...body,collectionAmount:99999})).status,422);
let r=await c.performOrderAction(env,ops,no,'correct_collection',body);assert(r.ok,JSON.stringify(r));let o=get().orders.find(x=>x.orderNo===no);assert.equal(o.cod,true);assert.equal(o.collectionFee,22.75);assert.equal(o.paymentStatus,'审核中');assert.equal(o.refundAmount,0);assert.equal(o.paymentProofs.length,2);assert.equal(o.fulfillmentStatus,'待审核');
assert.equal(db.prepare("SELECT count(*) n FROM order_events WHERE action='correct_collection'").get().n,1);
r=await c.performOrderAction(env,ops,no,'review_order',{approved:true,operation:2,logistics:3,confirmPayment:true,paid:449});assert(r.ok,JSON.stringify(r));assert.equal(get().orders.find(x=>x.orderNo===no).paymentStatus,'已付款');
assert.equal((await c.performOrderAction(env,ops,no,'correct_collection',{...body,cod:false})).status,409);
assert.equal((await c.performOrderCollectionAction(env,user,'create',{order:{...order,cod:undefined}})).status,422);
console.log('Type selection, correction permissions/limits, proofs, audit, independent receipt review and paid guard passed');
})().catch(e=>{console.error(e);process.exitCode=1});
