const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const state={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',name:'Product',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',name:'Buyer',status:'正常',visibleCategories:['A']}],systemUsers:[],purchases:[],auditLogs:[],orders:[{orderNo:'O',distributor:'Buyer',sku:'A1',qty:2,salePrice:10,distributorPrice:10,orderReviewStatus:'待运营审核',paymentStatus:'待付款',fulfillmentStatus:'待审核',cod:true,collectionAmount:30,feeRate:0,recipientName:'Client',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US'}]};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');db.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('S','sup.a','Supplier','unused','now','now');db.prepare('INSERT INTO supplier_categories VALUES(?,?)').run('A','S');
const env={DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Request,Response,URL,Date,TextEncoder,Uint8Array,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);
vm.runInContext(fs.readFileSync('worker/supplier-settlements.js','utf8')+'\n'+fs.readFileSync('worker/supplier-performance.js','utf8'),c);vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/supplier-finance.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const ops={role:'operations',username:'ops',categories:['A']},supplier={role:'supplier',username:'sup.a',supplierId:'S'},body={approved:true,operation:2,logistics:3,source:'supplier',assignments:[{sku:'A1',supplierId:'S'}]};
const get=()=>JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload);const put=s=>db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(s));
async function call(path,u,b){const url=new URL('https://test/api/'+path),r=await c.suppliersApi(new Request(url,{method:b?'POST':'GET',...(b?{body:JSON.stringify(b)}:{})}),env,u,url);return {status:r.status,data:await r.json()};}
(async()=>{
assert.equal(c.supplierLineCents(1.005,1),101);
assert.equal(c.supplierLineCents(1.005,3),302);
assert.equal(c.supplierLineCents(0,3),0);
db.exec("INSERT INTO supplier_shipping_rates SELECT id,'国内发货','USD',0,1,'now','test' FROM supplier_accounts;");
const baseState=get();baseState.skus[0].basePriceSupplierId='S';put(baseState);
const baseVersion=db.prepare('SELECT version FROM app_state WHERE id=1').get();
const basePlan=await c.prepareSupplierRouting(env,baseState,baseState.orders,ops,'supplier',body.assignments);
assert.equal(baseState.orders[0].supplierPurchaseSnapshot.priceSource,'base');
db.exec("INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,updated_at,updated_by) SELECT a.id,json_extract(s.value,'$.sku'),'国内发货','USD',300,'now','test' FROM supplier_accounts a,app_state r,json_each(r.payload,'$.skus') s;");
assert.equal(await c.commitSupplierRouting(env,baseVersion,baseState,baseState.orders,ops,basePlan,'{}','new origin override'),false);
assert.equal(db.prepare('SELECT count(*) n FROM supplier_tasks').get().n,0);
// Missing binding must not approve the order.
let r=await c.performOrderAction(env,ops,'O','review_order',{...body,assignments:[{sku:'A1',supplierId:'wrong'}]});assert.equal(r.status,409);assert.equal(get().orders[0].orderReviewStatus,'待运营审核');
// Inject a write failure: review and tasks must both roll back.
db.exec("CREATE TRIGGER fail_task BEFORE INSERT ON supplier_tasks BEGIN SELECT RAISE(ABORT,'test rollback'); END;");await assert.rejects(c.performOrderAction(env,ops,'O','review_order',body));assert.equal(get().orders[0].orderReviewStatus,'待运营审核');assert.equal(db.prepare('SELECT count(*) n FROM order_fx_locks').get().n,0);db.exec('DROP TRIGGER fail_task');
r=await c.performOrderAction(env,ops,'O','review_order',body);assert(r.ok,JSON.stringify(r));let t=db.prepare('SELECT * FROM supplier_tasks').get();assert.equal(t.status,'待放行');assert.equal(get().orders[0].fulfillmentMode,'supplier');assert.equal(get().orders[0].fulfillmentSource,'external');
assert.equal((await call('supplier-tasks',supplier)).data.tasks.length,0);assert.equal((await call('supplier-tasks/'+t.id+'/events',supplier)).status,404);assert.equal((await call('supplier-tasks/'+t.id+'/action',supplier,{version:t.version,action:'accept'})).status,404);
assert.equal((await c.performOrderAction(env,ops,'O','review_order',body)).status,409);assert.equal(db.prepare('SELECT count(*) n FROM supplier_tasks').get().n,1);
await c.releaseSupplierTasks(env);assert.equal(db.prepare('SELECT status FROM supplier_tasks').get().status,'待放行');
let s=get();s.orders[0].paymentStatus='已付款';s.orders[0].guaranteeStatus='已担保';put(s);await c.releaseSupplierTasks(env);t=db.prepare('SELECT * FROM supplier_tasks').get();assert.equal(t.status,'待接单');const version=t.version;await c.releaseSupplierTasks(env);assert.equal(db.prepare('SELECT version FROM supplier_tasks').get().version,version);
// An accept that occurs after the operator reads the plan invalidates the plan CAS.
let row=db.prepare('SELECT payload,version FROM app_state').get();s=JSON.parse(row.payload);const plan=await c.prepareSupplierRouting(env,s,s.orders,ops,'supplier',body.assignments);
assert.equal((await call('supplier-tasks/'+t.id+'/action',supplier,{version:t.version,action:'accept'})).status,200);assert.equal(await c.commitSupplierRouting(env,row,s,s.orders,ops,plan,'{}','race'),false);
r=await c.performOrderAction(env,ops,'O','set_fulfillment_source',{source:'external',reason:'change'});assert.equal(r.status,409);
t=db.prepare('SELECT * FROM supplier_tasks').get();assert.equal((await call('supplier-tasks/'+t.id+'/action',ops,{version:t.version,action:'withdraw',note:'Change supplier routing'})).status,200);assert.equal(db.prepare('SELECT status FROM supplier_tasks').get().status,'已撤回');assert.equal((await call('supplier-tasks',supplier)).data.tasks.length,0);
r=await c.performOrderAction(env,ops,'O','set_fulfillment_source',{source:'supplier',assignments:body.assignments,reason:'reassign'});assert(r.ok,JSON.stringify(r));assert.equal(db.prepare('SELECT count(*) n FROM supplier_tasks').get().n,1);assert.equal(db.prepare('SELECT status FROM supplier_tasks').get().status,'待接单');
// Cancellation blocks release and all supplier actions.
s=get();s.orders[0].cancellationStatus='待运营审核';put(s);t=db.prepare('SELECT * FROM supplier_tasks').get();assert.equal((await call('supplier-tasks/'+t.id+'/action',supplier,{version:t.version,action:'accept'})).status,409);
console.log('PASS atomic review+assignment and rollback, missing binding gate, unreleased privacy, payment/guarantee release, idempotency, concurrent acceptance CAS, accepted-task withdrawal before reassignment, cancelled order block');
})().catch(e=>{console.error(e);process.exitCode=1});
