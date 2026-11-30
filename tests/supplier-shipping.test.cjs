const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const state={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',name:'Product',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',name:'Buyer',status:'正常',visibleCategories:['A']}],systemUsers:[],purchases:[],auditLogs:[],orders:[{orderNo:'O',distributor:'Buyer',sku:'A1',qty:2,salePrice:10,distributorPrice:10,orderReviewStatus:'待运营审核',paymentStatus:'待付款',fulfillmentStatus:'待审核',cod:true,collectionAmount:30,feeRate:0,recipientName:'Client',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US'}]};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');db.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('S','sup.a','Supplier','unused','now','now');db.prepare('INSERT INTO supplier_categories VALUES(?,?)').run('A','S');
const env={DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Request,Response,URL,Date,TextEncoder,Uint8Array,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/supplier-finance.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const admin={role:'admin',username:'admin'},ops={role:'operations',username:'ops',categories:['A']},supplier={role:'supplier',username:'sup.a',supplierId:'S'},body={approved:true,operation:2,logistics:3,source:'supplier',assignments:[{sku:'A1',supplierId:'S'}]};
const get=()=>JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload);const put=s=>db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(s));
async function call(path,u,b){const url=new URL('https://test/api/'+path),r=await c.suppliersApi(new Request(url,{method:b?'POST':'GET',...(b?{body:JSON.stringify(b)}:{})}),env,u,url);return {status:r.status,data:await r.json()};}
vm.runInContext(fs.readFileSync('shared/finance.js','utf8')+';globalThis.F=FinancialReporting;',c);
(async()=>{
let state=get();state.skus.push({sku:'A2',name:'Product 2',category:'A',currency:'USD',channel1:3,customerPrice:10});state.orders.push({...state.orders[0],sku:'A2',qty:1});put(state);
for(const sku of ['A1','A2'])for(const [origin,price] of [['国内发货',1500],['国外发货',1800]])db.prepare('INSERT INTO supplier_purchase_prices VALUES(?,?,?,?,?,1,?,?)').run('S',sku,origin,'CNY',price,'now','test');
for(const [origin,freight] of [['国内发货',0],['国外发货',3000]])db.prepare('INSERT INTO supplier_shipping_rates VALUES(?,?,?,?,1,?,?)').run('S',origin,'CNY',freight,'now','test');
db.prepare('INSERT INTO fx_rate_cache VALUES(?,?)').run('USD/CNY',JSON.stringify({rate:7,quote:'CNY',base:'USD',updatedAt:new Date().toISOString(),fetchedAt:Date.now(),validUntil:Date.now()+3600000,source:'test'}));
const assignments=['A1','A2'].map(sku=>({sku,supplierId:'S',origin:'国外发货'}));
let r=await c.performOrderAction(env,ops,'O','review_order',{...body,assignments});assert(r.ok,JSON.stringify(r));const bill=db.prepare('SELECT * FROM supplier_bills').get();assert.equal(bill.goods_cents,5400);assert.equal(bill.shipping_cents,3000);assert.equal(bill.total_cents,8400,'Freight once for 3 units across 2 SKUs');
state=get();assert.equal(state.orders[0].supplierShippingCostSnapshot,30/7);state.orders.forEach(x=>{x.paymentStatus='已付款';x.paymentReview='approved';x.collectionAmount=100;x.guaranteeStatus='';});const report=c.F.records(state)[0];assert.equal(report.productCost,7.71);assert.equal(report.logistics,4.29);assert.equal(report.logisticsCharge,3,'Customer freight charge unchanged');
const oldOrder=JSON.stringify(get().orders),oldBill=JSON.stringify(db.prepare('SELECT * FROM supplier_bills').get());
assert.equal((await call('suppliers/prices',supplier,{kind:'shipping',supplierId:'S',origin:'国外发货',currency:'CNY',shipping:'40',version:1})).status,403);
const rate={kind:'shipping',supplierId:'S',origin:'国外发货',currency:'CNY',shipping:'40',version:1};
for(const role of [ops,supplier,{role:'finance'},{role:'distributor'}]){
 assert.equal((await call('suppliers/shipping-rates',role)).status,403);
 assert.equal((await call('suppliers/shipping-rates',role,rate)).status,403);
 assert.equal((await call('suppliers/prices',role,rate)).status,403);
}
assert.equal((await call('suppliers/shipping-rates',admin,rate)).status,200);
assert.equal((await call('suppliers/prices',ops)).data.products[0].shippingRates.find(r=>r.origin==='国外发货').shipping_cents,4000);
db.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('EMPTY','sup.empty','No SKU','unused','now','now');
const unbound=(await call('suppliers/shipping-rates',admin)).data.suppliers.find(s=>s.supplierId==='EMPTY');
assert.deepEqual(unbound.shippingRates,[]);
assert.equal((await call('suppliers/shipping-rates',admin,{...rate,supplierId:'EMPTY',shipping:0,version:0})).status,200);
assert.equal((await call('suppliers/shipping-rates',admin,{...rate,supplierId:'UNKNOWN',version:0})).status,404);
assert.equal((await call('suppliers/prices',admin,{kind:'shipping',supplierId:'S',origin:'国外发货',currency:'CNY',shipping:'50',version:1})).status,409);assert.equal(JSON.stringify(get().orders),oldOrder);assert.equal(JSON.stringify(db.prepare('SELECT * FROM supplier_bills').get()),oldBill);
// A freight change after planning must invalidate the atomic review/assignment commit.
let row=db.prepare('SELECT payload,version FROM app_state').get();state=JSON.parse(row.payload);const plan=await c.prepareSupplierRouting(env,state,state.orders,ops,'supplier',assignments);db.exec("UPDATE supplier_shipping_rates SET version=version+1 WHERE origin='国外发货'");assert.equal(await c.commitSupplierRouting(env,row,state,state.orders,ops,plan,'{}','race'),false);
// Domestic zero freight remains an explicit zero rather than fallback USD20.
for(const x of state.orders)x.supplierPurchaseSnapshot={supplierId:'S',origin:'国内发货',currency:'CNY',unitCents:1500,shipping:{cents:0,currency:'CNY',version:1}};await c.applySupplierPurchaseCosts(env,state.orders);const domestic=c.automaticSupplierBill(state.orders,state);assert.equal(domestic.goods,4500);assert.equal(domestic.shipping,0);assert.equal(state.orders[0].supplierShippingCostSnapshot,0);
console.log('PASS overseas 18 CNY x 3 + one 30 CNY freight across 2 SKUs, domestic zero freight, locked FX/company logistics cost, no customer charge rewrite, rate permissions/CAS and historical isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
