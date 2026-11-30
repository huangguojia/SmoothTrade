const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {createWarehouse,runLocalSite,signIn} = require('./helpers/local-site.cjs');

const legacy = new DatabaseSync(':memory:');
legacy.exec(readFileSync('drizzle/0000_profitflow_core.sql','utf8'));
legacy.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?)').run('test-session','operations','operations',null,'2099','2026');
const session = legacy.prepare('SELECT * FROM sessions').get();
legacy.exec(readFileSync('drizzle/0027_warehouse_sessions.sql','utf8'));
assert.deepEqual(legacy.prepare('SELECT * FROM sessions').get(),session);
legacy.exec(readFileSync('drizzle/0011_supplier_direct.sql','utf8'));
const staff={id:'STAFF',role:'运营',username:'ops'};
const oldAccount={id:'WH',role:'自营仓',name:'公司仓',username:'warehouse.demo',passwordHash:'old-hash',status:'正常'};
const orders=[{orderNo:'before-upgrade'}], purchases=[{poNo:'old-po'}];
legacy.prepare('INSERT INTO app_state VALUES(1,?,7,?,?)').run(JSON.stringify({systemUsers:[staff,oldAccount],orders,purchases}),'2026','admin');
legacy.prepare("INSERT INTO supplier_accounts(id,name,username,password_hash,created_at,updated_at) VALUES('ext','External','sup.ext','hash','2026','2026')").run();
legacy.prepare("INSERT INTO supplier_sessions VALUES('external-session','ext','2099')").run();
legacy.prepare("INSERT INTO sessions VALUES('warehouse-session','warehouse.demo','warehouse',NULL,'2099','2026')").run();
legacy.exec(readFileSync('drizzle/0028_self_operated_suppliers.sql','utf8'));
assert.deepEqual(legacy.prepare('SELECT * FROM sessions').all(),[session]);
assert.throws(()=>legacy.prepare("INSERT INTO sessions VALUES('unused','warehouse.demo','warehouse',NULL,'2099','2026')").run());
const migrated=legacy.prepare('SELECT a.username,a.supplier_type,a.password_hash,s.expires_at FROM supplier_sessions s JOIN supplier_accounts a ON s.supplier_id=a.id WHERE s.token_hash=?');
assert.deepEqual({...migrated.get('warehouse-session')},{username:'warehouse.demo',supplier_type:'self_operated',password_hash:'old-hash',expires_at:'2099'});
assert.equal(migrated.get('external-session').supplier_type,'external');
assert.deepEqual(JSON.parse(legacy.prepare('SELECT payload FROM app_state').get().payload),{systemUsers:[staff],orders,purchases});
legacy.exec(readFileSync('drizzle/0012_supplier_sku_bindings.sql','utf8'));
const oldStock={systemUsers:[staff],orders,skus:[{sku:'OWN',category:'Own'},{sku:'OTHER',category:'Other'}],
  purchases:['OWN','OTHER'].map(sku=>({poNo:'PRE',sku,qty:1,status:'已入库'}))};
legacy.prepare('UPDATE app_state SET payload=?').run(JSON.stringify(oldStock));
legacy.prepare('INSERT INTO supplier_categories VALUES(?,?)').run('Other','ext');
legacy.exec(readFileSync('drizzle/0029_supplier_stock_ownership.sql','utf8'));
assert.deepEqual(JSON.parse(legacy.prepare('SELECT payload FROM app_state').get().payload),{...oldStock,legacyWarehouseSupplierId:'warehouse:WH'});
assert.deepEqual(legacy.prepare('SELECT sku,supplier_id FROM supplier_sku_bindings').all().map(x=>[x.sku,x.supplier_id]),[['OWN','warehouse:WH']]);
legacy.prepare("INSERT INTO supplier_tasks(id,order_no,supplier_id,payload,status,tracking_no,created_at,updated_at) VALUES('old','before-upgrade','ext','{}','已发货','OLD-TRACK','2026','2026')").run();
legacy.exec(readFileSync('drizzle/0032_supplier_inventory_mode.sql','utf8'));
assert(legacy.prepare('SELECT inventory_mode FROM supplier_accounts').all().every(a=>a.inventory_mode==='platform'));
legacy.prepare("UPDATE supplier_accounts SET inventory_mode='external' WHERE id='ext'").run();
assert.deepEqual(Array.from(Object.values(legacy.prepare("SELECT shipped_inventory_mode,tracking_no FROM supplier_tasks WHERE id='old'").get())),['platform','OLD-TRACK']);
assert.throws(()=>legacy.prepare("UPDATE supplier_accounts SET inventory_mode='unknown'").run(),/CHECK/);
legacy.close();

runLocalSite(async (origin,password,root)=>{
  const admin=await signIn(origin,'admin',password), ops=await signIn(origin,'operations',password);
  const initial=(await admin('state')).state;
  await admin('state/changes',{changes:['categories','assignedCategories'].map(field=>({field,before:initial[field],after:['Company']})),auditLogs:[]});
  const dbFile=path.join(root,'db','profitflow.db');
  const db=new DatabaseSync(dbFile);
  let previous;
  try {
    previous=JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
    // Historical data predates the mandatory supplier binding.
    previous.skus.push({sku:'IN-1',name:'Inbound',category:'Company',currency:'USD',channel1:12,customerPrice:19,lowStock:0});
    const old={orderNo:'LEGACY',sku:'IN-1',qty:1,fulfillmentStatus:'待审核',recipientName:'Historical record',paidAmount:12,
      distributor:initial.customers[0].name,date:'2026-11-28',cod:false,orderReviewStatus:'待运营审核',paymentStatus:'待付款',
      settlementStatus:'非代收',salePrice:19,distributorPrice:19};
    previous.orders.push(old,{...old,orderNo:'DIRECT',fulfillmentMode:'supplier',fulfillmentSource:'external'});
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(previous));
  } finally { db.close(); }
  const warehouse=await createWarehouse(origin,admin,password);
  const identity=(await warehouse('session')).user;
  assert.equal(identity.role,'supplier');
  assert.equal(identity.supplierType,'self_operated');
  assert(!(await admin('state')).state.systemUsers.some(a=>a.username===identity.username));
  const account=(await admin('suppliers')).accounts.find(a=>a.id===identity.supplierId);
  assert.deepEqual(account.categories,[]);
  await admin('customers',{name:'Same login',account:identity.username,password},409);
  const obsolete={id:'OLD',name:'Old role',username:'old.test',role:'自营仓',status:'正常',password};
  await admin('state/changes',{changes:[{field:'systemUsers',key:obsolete.id,before:[],after:[obsolete]}],auditLogs:[]},422);
  await admin('suppliers/'+account.id+'/account',{version:account.version,supplierType:'external'},422);
  await admin('suppliers/sku-binding',{sku:'IN-1',version:0,supplierId:account.id});
  await admin('supplier-settlements/terms',{supplierId:account.id,version:0,days:0});
  assert((await admin('supplier-settlements')).terms.some(t=>t.id===account.id));
  assert((await ops('suppliers')).accounts.some(a=>a.id===account.id));
  const {id:externalId}=await admin('suppliers',{name:'外部供货方',username:'sup.external',password,categories:['Company']});
  await admin('suppliers/sku-binding',{sku:'IN-1',version:1,supplierId:externalId});
  const external=await signIn(origin,'sup.external',password);
  assert.equal((await external('session')).user.supplierType,'external');
  assert.deepEqual((await external('state')).state.purchases,[]);
  assert.deepEqual((await warehouse('supplier-tasks')).tasks,[]);
  const poNo='PO-WH-01';
  const line={poNo,sku:'IN-1',qty:8,receivedQty:7,damagedQty:1,price:12,currency:'USD',date:'2026-11-28',status:'已入库'};
  const patch={changes:[{field:'purchases',key:poNo,before:[],after:[line]}],auditLogs:[]};
  const externalLine={...line,price:2,qty:12,receivedQty:12,damagedQty:0,supplierId:identity.supplierId};
  const extResult=await external('state/changes',{changes:[{...patch.changes[0],after:[externalLine]}],auditLogs:[],supplierType:'self_operated'});
  assert.equal(extResult.state.purchases[0].supplierId,externalId);
  assert.equal(extResult.state.purchases[0].operator,'sup.external');
  assert.deepEqual((await warehouse('state')).state.purchases,[]);
  await external('suppliers/'+externalId+'/legacy-stock',{},403);
  await admin('suppliers/'+externalId+'/legacy-stock',{},409);
  await ops('state/changes',patch,403);
  const result=await warehouse('state/changes',patch);
  assert.equal(result.state.purchases[0].operator,'sup.warehouse.test');
  assert.equal(result.state.purchases.length,1);
  assert.equal(result.state.skus[0].customerPrice,undefined);
  assert.deepEqual(result.state.customers,[]);
  assert.deepEqual(result.state.systemUsers,[]);
  assert.deepEqual(result.state.orders.map(o=>o.orderNo),['LEGACY']);
  assert.equal(result.state.orders[0].paidAmount,undefined);
  assert.equal(result.state.orders[0].recipientName,undefined);
  const saved=new DatabaseSync(dbFile,{readOnly:true});
  try { assert.deepEqual(JSON.parse(saved.prepare('SELECT payload FROM business_state').get().payload).orders,previous.orders); }
  finally { saved.close(); }
  const full=(await ops('state')).state;
  assert.equal(full.purchases[0].receivedQty-full.purchases[0].damagedQty,6);
  assert(full.auditLogs.some(x=>x.action==='供应商采购入库' && x.user==='sup.warehouse.test' && x.orderNo===poNo));
  await warehouse('state/changes',patch,409);
  await warehouse('state/changes',{changes:[{field:'purchases',key:poNo,before:[result.state.purchases[0]],after:[]}],auditLogs:[]},403);
  await warehouse('state/changes',{changes:[{field:'assignedCategories',before:['Company'],after:[]}],auditLogs:[]},403);
  await warehouse('finance/records',undefined,403);
  await warehouse('orders/O/actions/payment_review',{approved:true},403);
  assert.equal((await warehouse('supplier-settlements')).terms[0].id,account.id);
  assert.deepEqual((await external('state')).state.purchases.map(x=>[x.poNo,x.price,x.receivedQty]),[[poNo,2,12]]);
  assert.equal((await warehouse('state')).state.purchases[0].price,12);
  assert.equal(full.supplierStockBooks,undefined);
  assert.deepEqual((await external('state')).state.orders,[]);
  await admin('suppliers/'+account.id+'/account',{version:account.version,status:'停用'});
  await warehouse('state',undefined,401);
  const disabled=(await admin('suppliers')).accounts.find(a=>a.id===account.id);
  await admin('suppliers/'+account.id+'/account',{version:disabled.version,status:'正常'});
  const restored=await signIn(origin,account.username,password);
  assert.equal((await restored('session')).user.supplierId,account.id);
}).then(()=>console.log('PASS self-operated warehouse access, stock receipt, replay, audit, deactivation and session migration'))
  .catch(err=>{console.error(err);process.exitCode=1;});
