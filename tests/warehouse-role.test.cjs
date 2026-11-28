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
legacy.close();

runLocalSite(async (origin,password,root)=>{
  const admin=await signIn(origin,'admin',password), ops=await signIn(origin,'operations',password);
  const initial=(await admin('state')).state;
  await admin('state/changes',{changes:['categories','assignedCategories'].map(field=>({field,before:initial[field],after:['Company']})),auditLogs:[]});
  await ops('skus/import',{rows:[{sku:'IN-1',name:'Inbound',category:'Company',currency:'USD',channel1:12,customerPrice:19,expected:null}]});
  const dbFile=path.join(root,'db','profitflow.db');
  const db=new DatabaseSync(dbFile);
  let previous;
  try {
    previous=JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
    const old={orderNo:'LEGACY',sku:'IN-1',qty:1,fulfillmentStatus:'待审核',recipientName:'Historical record',paidAmount:12,
      distributor:initial.customers[0].name,date:'2026-11-28',cod:false,orderReviewStatus:'待运营审核',paymentStatus:'待付款',
      settlementStatus:'非代收',salePrice:19,distributorPrice:19};
    previous.orders.push(old,{...old,orderNo:'DIRECT',fulfillmentMode:'supplier',fulfillmentSource:'external'});
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(previous));
  } finally { db.close(); }
  const warehouse=await createWarehouse(origin,admin,password);
  assert.equal((await warehouse('session')).user.role,'warehouse');
  const poNo='PO-WH-01';
  const line={poNo,sku:'IN-1',qty:8,receivedQty:7,damagedQty:1,price:12,currency:'USD',date:'2026-11-28',status:'已入库'};
  const patch={changes:[{field:'purchases',key:poNo,before:[],after:[line]}],auditLogs:[]};
  await ops('state/changes',patch,403);
  const result=await warehouse('state/changes',patch);
  assert.equal(result.state.purchases[0].operator,'warehouse.test');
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
  assert(full.auditLogs.some(x=>x.action==='自营仓采购入库' && x.user==='warehouse.test' && x.orderNo===poNo));
  await warehouse('state/changes',patch,409);
  await warehouse('state/changes',{changes:[{field:'purchases',key:poNo,before:[result.state.purchases[0]],after:[]}],auditLogs:[]},403);
  await warehouse('state/changes',{changes:[{field:'assignedCategories',before:['Company'],after:[]}],auditLogs:[]},403);
  await warehouse('finance/records',undefined,403);
  await warehouse('orders/O/actions/payment_review',{approved:true},403);
  await warehouse('supplier-settlements',undefined,403);
  const account=(await admin('state')).state.systemUsers.find(x=>x.username==='warehouse.test');
  await admin('state/changes',{changes:[{field:'systemUsers',key:account.id,before:[account],after:[{...account,status:'停用'}]}],auditLogs:[]});
  await warehouse('state',undefined,401);
}).then(()=>console.log('PASS self-operated warehouse access, stock receipt, replay, audit, deactivation and session migration'))
  .catch(err=>{console.error(err);process.exitCode=1;});
