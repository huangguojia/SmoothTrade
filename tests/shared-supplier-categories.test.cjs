const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {runLocalSite,signIn,setupCategoryAccess}=require('./helpers/local-site.cjs');
const {seedCases} = require('./statement-reversal-journey.test.cjs');

async function run(origin,password,root) {
  const admin=await signIn(origin,'admin',password), ops=await signIn(origin,'operations',password);
  const {state:initial,viewer:adminViewer}=await admin('state'), categories=['配件','工具'];
  assert.deepEqual(adminViewer,{role:'admin',username:'admin',distributorId:null});
  const oldBuyer=initial.customers[0];
  await setupCategoryAccess(admin,initial,categories,oldBuyer);
  const a=(await admin('suppliers',{name:'自营',username:'sup.one',password,categories,supplierType:'self_operated'})).id;
  const b=(await admin('suppliers',{name:'外部',username:'sup.two',password,categories:['配件']})).id;
  const external=await signIn(origin,'sup.two',password);
  const rows=['HEAD','TOOL'].map(sku=>({sku,name:sku,category:sku==='TOOL'?'工具':'配件',currency:'USD',channel1:4,customerPrice:10,expected:null}));
  await ops('skus/import',{rows});
  const request=await external('suppliers/sku-requests',{kind:'create',sku:'CABLE',name:'线材',category:'配件',currency:'USD',supplyPrice:4,
    originPrices:{'国内发货':{unitPrice:4,currency:'USD',version:0}}});
  await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:10});
  await admin('suppliers/shipping-rates',{supplierId:b,origin:'国内发货',shipping:0,currency:'USD',version:0});
  const create=async(account,rules,expected)=>{
    const {customer}=await admin('customers',{account,name:account,password},201);
    assert.deepEqual(customer.visibleCategories,[]);
    return admin('customers/'+customer.id+'/purchase-scope',{
      visibleCategories:categories,supplierScope:rules,expected:{visibleCategories:[],supplierScope:[]}
    },expected);
  };
  const selection=ids=>[{category:'配件',supplierIds:ids}];
  const order={date:'2026-12-01',recipientName:'Test',address1:'1 Test St',city:'Town',state:'CA',postalCode:'90001',country:'US',cod:false};
  await create('buyer.first',[{category:'工具',supplierIds:[b]}],422);
  const first=(await admin('state')).state.customers.find(c=>c.account==='buyer.first');
  await admin('customers/'+first.id+'/purchase-scope',{visibleCategories:['配件'],supplierScope:selection([b]),expected:{visibleCategories:[],supplierScope:[]}});
  const firstLogin=await signIn(origin,'BUYER.FIRST',password);
  const {state:firstCatalog,viewer:buyerViewer}=await firstLogin('state');
  assert.deepEqual(buyerViewer,{role:'distributor',username:first.account,distributorId:first.id});
  assert.deepEqual(firstCatalog.customers.map(c=>c.id),[buyerViewer.distributorId]);
  const firstOrder=(await firstLogin('orders/actions/create',{order:{...order,items:[{sku:'CABLE',qty:1}]}})).orderNos[0];
  await create('buyer.bad',selection(['unknown']),422);
  await create('buyer.dup',selection([a,a]),422);
  // Keep the legacy reconciliation sample intact when opening an account.
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const oldOrder=()=>db.prepare("SELECT version,lines_snapshot FROM order_headers WHERE order_no='R9-S1'").get();
  try {
    const historicalState=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    delete historicalState.customers.find(c=>c.id===oldBuyer.id).supplierScope;
    seedCases(db,historicalState);
    const history=oldOrder();
    await create('buyer.cable',selection([b]),200);
    await create('buyer.both',selection([a,b]),200);
    assert.deepEqual(oldOrder(),history);
    // Current buyers can receive the same numeric IDs once used by four demo accounts.
    const current=(await admin('state')).state.customers;
    assert.equal(current.find(c=>c.id==='CUS-004').account,'buyer.cable');
    for(const username of ['buyer.first','buyer.bad','buyer.dup','buyer.cable'])
      assert(current.some(c=>c.account===username));
    const firstView=(await firstLogin('state')).state;
    assert(firstView.orders.some(o=>o.orderNo===firstOrder && o.distributor===first.name));
    assert.deepEqual(firstView.customers[0].visibleCategories,['配件']);
    assert.deepEqual(firstView.customers[0].supplierScope,selection([b]));
    assert.deepEqual(firstView.skus.map(p=>p.sku),['CABLE']);
  } finally {db.close();}
  const buyer=await signIn(origin,'buyer.cable',password), both=await signIn(origin,'buyer.both',password);
  const codes=async api=>(await api('state')).state.skus.map(p=>p.sku).sort();
  assert.deepEqual(await codes(buyer),['CABLE','TOOL']);
  assert.deepEqual(await codes(both),['CABLE','HEAD','TOOL']);
  assert.deepEqual(await codes(await signIn(origin,'distributor',password)),['CABLE','HEAD','TOOL']);
  const place=(sku,expected)=>buyer('orders/actions/create',{order:{...order,items:[{sku,qty:1}]}},expected);
  await ops('customers/purchase-options',undefined,403);
  await buyer('customers/purchase-options',undefined,403);
  const login={account:'buyer.pending',name:'运营开户',password};
  await admin('customers',{...login,visibleCategories:categories,supplierScope:selection([b])},422);
  await ops('customers',{...login,supplierScope:selection([b])},403);
  await ops('customers',{...login,visibleCategories:['配件']},403);
  const {customer:pendingBuyer}=await ops('customers',login,201);
  assert.deepEqual(pendingBuyer.visibleCategories,[]);
  const pendingLogin=await signIn(origin,login.account,password);
  const orderSku=(sku,status)=>pendingLogin('orders/actions/create',{order:{...order,items:[{sku,qty:1}]}},status);
  assert.deepEqual(await codes(pendingLogin),[]);
  await orderSku('CABLE',403);
  const edit='customers/'+pendingBuyer.id+'/purchase-scope', empty={visibleCategories:[],supplierScope:[]};
  const cableOnly={visibleCategories:['配件'],supplierScope:selection([b])}, all={visibleCategories:['配件'],supplierScope:[]};
  await ops(edit,{...cableOnly,expected:empty},403);
  await ops('state/changes',{changes:[{field:'customers',key:pendingBuyer.id,before:[pendingBuyer],after:[{...pendingBuyer,...all}]}],auditLogs:[]},403);
  await admin(edit,{visibleCategories:['配件'],supplierScope:selection([]),expected:empty},422);
  await admin(edit,{visibleCategories:['工具'],supplierScope:[{category:'工具',supplierIds:[b]}],expected:empty},422);
  await admin(edit,{...cableOnly,expected:empty});
  assert.deepEqual(await codes(pendingLogin),['CABLE']);
  await orderSku('HEAD',422);
  await orderSku('TOOL',403);
  const grantedOrder=(await orderSku('CABLE')).orderNos[0];
  await admin(edit,{...all,expected:empty},409);
  assert.deepEqual(await codes(pendingLogin),['CABLE']);
  await admin(edit,{...all,expected:cableOnly});
  assert.deepEqual(await codes(pendingLogin),['CABLE','HEAD']);
  await admin(edit,{...empty,expected:all});
  await orderSku('CABLE',403);
  assert((await pendingLogin('state')).state.orders.some(o=>o.orderNo===grantedOrder));
  assert.match((await place('HEAD',422)).error,/供应商.*范围/);
  assert.match((await buyer('orders/actions/import',{lines:[{...order,sku:'HEAD',qty:1}]},422)).error,/供应商.*范围/);
  const no=(await place('CABLE')).orderNos[0];
  assert((await buyer('state')).state.orders.some(o=>o.orderNo===no));
  await ops('orders/'+no+'/actions/review_order',{approved:true,source:'supplier',operation:0,logistics:0,
    assignments:[{sku:'CABLE',supplierId:b,origin:'国内发货'}]});
  assert.equal((await admin('supplier-tasks')).tasks.find(t=>t.order_no===no).supplier_id,b);
  const pending=(await place('CABLE')).orderNos[0];
  const catalog=(await external('suppliers/catalog')).products;
  assert.deepEqual(catalog.map(p=>p.sku),['CABLE']);
  // Subsequent ownership/availability changes update the catalog without hiding prior orders.
  await admin('suppliers/sku-binding',{sku:'CABLE',supplierId:a,version:1});
  assert.deepEqual(await codes(buyer),['TOOL']);
  assert.match((await place('CABLE',422)).error,/供应商.*范围/);
  const rerouted=await ops('orders/'+pending+'/actions/review_order',{approved:true,source:'supplier',operation:0,logistics:0,
    assignments:[{sku:'CABLE',supplierId:a,origin:'国内发货'}]},409);
  assert.match(rerouted.error,/供应商.*范围/);
  assert.equal((await admin('supplier-tasks')).tasks.find(t=>t.order_no===no).supplier_id,b);
  assert((await buyer('state')).state.orders.some(o=>o.orderNo===no));
  await admin('suppliers/sku-binding',{sku:'CABLE',supplierId:b,version:2});
  await admin('suppliers/'+b+'/account',{version:1,status:'停用',categories:['配件']});
  assert.deepEqual(await codes(buyer),['TOOL']);
  assert.deepEqual(await codes(await signIn(origin,'distributor',password)),['HEAD','TOOL']);
  assert.match((await place('CABLE',422)).error,/供应商已停用/);
  assert((await buyer('state')).state.orders.some(o=>o.orderNo===no));
  await create('buyer.closed',selection([b]),422);
}
async function checkOriginalDemoCleanup(origin,password,root){
  const admin=await signIn(origin,'admin',password);
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try {
    const state=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const existing=state.customers.map(c=>c.id);
    const samples=[
      ['CUS-001','West Coast','westcoast.client','2026-08-12'],
      ['CUS-002','East Hub','easthub.client','2026-08-28'],
      ['CUS-003','Wedding Mail Co.','weddingmail.client','2026-09-02'],
      ['CUS-004','Pacific Retail','pacific.client','2026-09-20']
    ];
    state.customers.push(...samples.map(([id,name,account,createdAt])=>({id,name,account,createdAt})));
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(state));
    assert.deepEqual((await admin('state')).state.customers.map(c=>c.id),existing);
    const stored=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    assert.equal(stored.dataCorrections.seedCustomersPurgeV108.phase,'done');
  } finally { db.close(); }
}
runLocalSite(run).then(()=>runLocalSite(checkOriginalDemoCleanup)).then(()=>console.log('PASS shared categories, supplier entitlement, live ownership and historical orders'))
  .catch(error=>{console.error(error);process.exitCode=1;});
