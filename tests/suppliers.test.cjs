const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0001_login_rate_limit.sql','0002_order_events.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0028_self_operated_suppliers.sql','0032_supplier_inventory_mode.sql','0033_supplier_category_memberships.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const state={categories:['A','B'],assignedCategories:['A','B'],skus:[{sku:'A1',name:'Product A',category:'A'},{sku:'B1',name:'Product B',category:'B'}],customers:[],systemUsers:[],orders:['A1','B1'].map(sku=>({orderNo:'O1',sku,qty:2,orderReviewStatus:'已确认',paymentStatus:'已付款',fulfillmentStatus:'待发货',recipientName:'Buyer',address1:'1 Road',city:'Town',state:'CA',postalCode:'12345',country:'US',distributorPrice:99,collectionAmount:1000,distributor:'secret'}))};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');
const env={DB:{prepare(sql){return {sql,args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Request,Response,URL,Date,TextEncoder,Uint8Array,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);
vm.runInContext(fs.readFileSync('worker/supplier-settlements.js','utf8')+'\n'+fs.readFileSync('worker/supplier-performance.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/supplier-finance.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const admin={role:'admin',username:'admin'},ops={role:'operations',username:'ops',categories:['A','B']};
async function call(path,u,body){const url=new URL('https://test/api/'+path),req=new Request(url,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),r=await c.suppliersApi(req,env,u,url);return {status:r.status,data:await r.json()};}
(async()=>{
const stockState={skus:[{sku:'A',currency:'USD'}],supplierStockBooks:{S:{issues:[],purchases:[{sku:'A',poNo:'1',qty:3,price:2,status:'已入库'}]}}};
const issue=(id,qty)=>c.recordSupplierStockIssue(stockState,{supplier_id:'S',id,order_no:'O'+id},[{sku:'A',qty}],'2026-11-28');
assert.equal(issue('1',2),'');
stockState.supplierStockBooks.S.purchases.push({sku:'A',poNo:'2',qty:1,price:8,status:'已入库'});
assert.equal(issue('2',2),'');
assert.equal(issue('2',2),'');
assert.deepEqual(stockState.supplierStockBooks.S.issues.map(x=>x.costCents),[400,1000]);
assert.match(issue('3',1),/可用库存 0/);
const before=JSON.stringify(db.prepare('SELECT * FROM app_state').get());
const a=await call('suppliers',admin,{name:'Supplier A',username:'sup.a1',password:'Testing!2026',categories:['A']}),b=await call('suppliers',admin,{name:'Supplier B',username:'sup.b1',password:'Testing!2026',categories:['B']});assert.equal(a.status,200,JSON.stringify(a));assert.equal(b.status,200);
assert.equal(before,JSON.stringify(db.prepare('SELECT * FROM app_state').get()));
assert.equal((await call('suppliers',ops,{name:'bad'})).status,403);
const shared=await call('suppliers',admin,{name:'Supplier C',username:'sup.c1',password:'Testing!2026',categories:['A']});
assert.equal(shared.status,200);
assert.equal((await call('suppliers',admin,{name:'duplicate login',username:'sup.c1',password:'Testing!2026',categories:['A']})).status,409);
assert.equal(db.prepare('SELECT count(*) n FROM supplier_accounts').get().n,3);
const directory=(await call('suppliers',admin)).data.accounts;
assert.deepEqual(directory.filter(x=>x.categories.includes('A')).map(x=>x.id).sort(),[a.data.id,shared.data.id].sort());
assert.deepEqual(directory.filter(x=>x.defaultCategories.includes('A')).map(x=>x.id),[a.data.id]);
assert.equal((await call('supplier-tasks/dispatch',{...ops,categories:['A']},{orderNo:'O1'})).status,404);
assert.equal((await call('supplier-tasks/dispatch',ops,{orderNo:'O1'})).status,409);
db.exec("INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,updated_at,updated_by) SELECT a.id,json_extract(s.value,'$.sku'),'国内发货','USD',300,'now','test' FROM supplier_accounts a,app_state r,json_each(r.payload,'$.skus') s;");
db.exec("INSERT INTO supplier_shipping_rates SELECT id,'国内发货','USD',0,1,'now','test' FROM supplier_accounts;");
assert.equal((await call('supplier-tasks/dispatch',ops,{orderNo:'O1'})).data.count,2);
assert.equal((await call('supplier-tasks/dispatch',ops,{orderNo:'O1'})).status,409);
assert(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders.every(x=>x.fulfillmentSource==='external'));
const ua={role:'supplier',username:'sup.a1',supplierId:a.data.id},ub={role:'supplier',username:'sup.b1',supplierId:b.data.id};
let ta=(await call('supplier-tasks',ua)).data.tasks[0],tb=(await call('supplier-tasks',ub)).data.tasks[0];assert.equal((await call('supplier-tasks',ua)).data.tasks.length,1);assert.equal(ta.payload.items[0].sku,'A1');assert(!JSON.stringify(ta).includes('secret'));assert(!JSON.stringify(ta).includes('distributorPrice'));assert(!JSON.stringify(ta).includes('collectionAmount'));
assert.equal((await call('supplier-tasks/'+tb.id+'/action',ua,{version:1,action:'accept'})).status,404);
assert.equal((await call('supplier-tasks/'+ta.id+'/action',ua,{version:1,action:'confirm'})).status,422);
const current=JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload);
current.supplierStockBooks=Object.fromEntries([[ua,'A1'],[ub,'B1']].map(([user,sku])=>[user.supplierId,{purchases:[{poNo:'OPEN',sku,qty:4,price:2,status:'已入库'}],issues:[]}]));
const cancelled=structuredClone(current);cancelled.orders.forEach(o=>o.cancellationStatus='待运营审核');db.prepare('UPDATE app_state SET payload=? WHERE id=1').run(JSON.stringify(cancelled));
assert.equal((await call('supplier-tasks/'+ta.id+'/action',ua,{version:1,action:'accept'})).status,409);
db.prepare('UPDATE app_state SET payload=? WHERE id=1').run(JSON.stringify(current));
for(const [u,t] of [[ua,ta],[ub,tb]]){assert.equal((await call('supplier-tasks/'+t.id+'/action',u,{version:1,action:'accept'})).status,200);assert.equal((await call('supplier-tasks/'+t.id+'/action',u,{version:1,action:'accept'})).status,409);assert.equal((await call('supplier-tasks/'+t.id+'/action',u,{version:2,action:'ship',carrier:'UPS',trackingNo:'TRACK-'+t.id})).status,200);if(t.id===ta.id)assert(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders.every(x=>x.fulfillmentStatus==='待发货'));}
assert.equal((await call('supplier-tasks/'+ta.id+'/action',ops,{version:3,action:'confirm'})).status,422,'No second logistics approval');
assert(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders.every(x=>x.fulfillmentStatus==='已发货'));
assert.equal((await call('supplier-tasks/'+tb.id+'/action',ops,{version:3,action:'confirm'})).status,422);
const shipped=JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders;assert(shipped.every(x=>x.fulfillmentStatus==='已发货'));assert.notEqual(shipped[0].trackingNo,shipped[1].trackingNo);
assert.equal(db.prepare('SELECT count(*) n FROM supplier_events').get().n,9);
// Uploaded logistics does not need approval; exceptions still block completion.
let currentTask=db.prepare('SELECT * FROM supplier_tasks WHERE id=?').get(ta.id);
assert.equal(currentTask.status,'已发货');assert.equal((await call('supplier-tasks/'+ta.id+'/action',ua,{version:currentTask.version,action:'ship',carrier:'UPS',trackingNo:'CHANGE'})).status,422);
assert.equal((await call('supplier-tasks/'+ta.id+'/action',ua,{version:currentTask.version,action:'exception',note:'单号有误'})).status,200);
assert.equal((await c.performOrderAction(env,ops,'O1','delivery',{})).status,409);
currentTask=db.prepare('SELECT * FROM supplier_tasks WHERE id=?').get(ta.id);assert.equal((await call('supplier-tasks/'+ta.id+'/action',ops,{version:currentTask.version,action:'ship',carrier:'UPS',trackingNo:'FIXED-TRACK'})).status,200);
// Reject a reused tracking number across orders before any shipment writes.
let extraState=JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload);extraState.orders.push({...extraState.orders.find(x=>x.sku==='A1'),orderNo:'O2',fulfillmentStatus:'待发货',carrier:'',trackingNo:''});db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(extraState));
db.prepare("INSERT INTO supplier_tasks(id,order_no,supplier_id,payload,status,created_at,updated_at) VALUES('duplicate','O2',?,?,'待接单','now','now')").run(ta.supplier_id,JSON.stringify(ta.payload));
assert.equal((await call('supplier-tasks/duplicate/action',ua,{version:1,action:'ship',carrier:'UPS',trackingNo:'FIXED-TRACK'})).status,409);assert.equal(db.prepare("SELECT version FROM supplier_tasks WHERE id='duplicate'").get().version,1);
assert.equal((await call('supplier-tasks/duplicate/action',ua,{version:1,action:'ship',carrier:'UPS',trackingNo:'BAD\nTRACK'})).status,422);
// Old awaiting-review tasks synchronize into shipped orders, never auto-sign.
extraState=JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload);extraState.orders.filter(x=>x.orderNo==='O1').forEach(x=>x.fulfillmentStatus='待发货');db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(extraState));db.prepare("UPDATE supplier_tasks SET status='待运营核实' WHERE order_no='O1'").run();await c.syncSupplierLogistics(env);assert(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders.filter(x=>x.orderNo==='O1').every(x=>x.fulfillmentStatus==='已发货'));
assert.equal((await c.performOrderAction(env,ua,'O1','delivery',{})).status,403);assert((await c.performOrderAction(env,ops,'O1','delivery',{})).ok);assert(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders.filter(x=>x.orderNo==='O1').every(x=>x.fulfillmentStatus==='已签收'));

// Login/session work without altering existing session CHECK constraint.
let response=await c.api(new Request('https://test/api/login',{method:'POST',body:JSON.stringify({username:'SUP.A1',password:'Testing!2026'})}),env,new URL('https://test/api/login'));assert.equal(response.status,200);const cookie=response.headers.get('set-cookie').split(';')[0];assert.equal((await response.json()).user.role,'supplier');
for(const path of ['/api/finance/records','/api/payment-proofs/secret','/api/skus/import','/api/orders/actions/create']){response=await c.api(new Request('https://test'+path,{headers:{cookie}}),env,new URL('https://test'+path));assert.equal(response.status,403,path);}
response=await c.api(new Request('https://test/api/state',{headers:{cookie}}),env,new URL('https://test/api/state'));const publicData=await response.json();assert.deepEqual(publicData.state.orders.map(x=>[x.taskId,x.sku,x.qty]),[[ta.id,'A1',2]]);
assert.equal(publicData.state.supplierStockBooks,undefined);assert.equal(publicData.state.customers.length,0);
assert.equal((await call('suppliers/'+a.data.id+'/account',admin,{version:1,status:'停用'})).status,200);assert.equal(await c.session(new Request('https://test',{headers:{cookie}}),env),null);
console.log('PASS supplier creation and atomic category uniqueness, login and revocation, cross-supplier and financial isolation, category permission, dispatch deduplication, external inventory source, task transitions and stale versions, multi-supplier aggregate shipment and audit events');
})().catch(e=>{console.error(e);process.exitCode=1});
