const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {runLocalSite,signIn} = require('./helpers/local-site.cjs');
const {seedCases} = require('./statement-reversal-journey.test.cjs');

async function run(origin,password,root) {
  const admin=await signIn(origin,'admin',password), ops=await signIn(origin,'operations',password);
  const initial=(await admin('state')).state, categories=['配件','工具'];
  const oldBuyer=initial.customers[0];
  await admin('state/changes',{changes:[
    ...['categories','assignedCategories'].map(field=>({field,before:initial[field],after:categories})),
    {field:'customers',key:oldBuyer.id,before:[oldBuyer],after:[{...oldBuyer,visibleCategories:categories}]},
  ],auditLogs:[]});
  const a=(await admin('suppliers',{name:'自营',username:'sup.one',password,categories,supplierType:'self_operated'})).id;
  const b=(await admin('suppliers',{name:'外部',username:'sup.two',password,categories:['配件']})).id;
  const external=await signIn(origin,'sup.two',password);
  const rows=['HEAD','TOOL'].map(sku=>({sku,name:sku,category:sku==='TOOL'?'工具':'配件',currency:'USD',channel1:4,customerPrice:10,expected:null}));
  await ops('skus/import',{rows});
  const request=await external('suppliers/sku-requests',{kind:'create',sku:'CABLE',name:'线材',category:'配件',currency:'USD',supplyPrice:4,
    originPrices:{'国内发货':{unitPrice:4,currency:'USD',version:0}}});
  await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:10});
  await admin('suppliers/shipping-rates',{supplierId:b,origin:'国内发货',shipping:0,currency:'USD',version:0});
  const create=(account,rules,expected)=>admin('customers',{account,name:account,password,supplierScope:rules},expected);
  const selection=ids=>[{category:'配件',supplierIds:ids}];
  await create('buyer.wrong',[{category:'工具',supplierIds:[b]}],422);
  await create('buyer.bad',selection(['unknown']),422);
  await create('buyer.dup',selection([a,a]),422);
  // Keep the legacy reconciliation sample intact when opening an account.
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const oldOrder=()=>db.prepare("SELECT version,lines_snapshot FROM order_headers WHERE order_no='R9-S1'").get();
  try {
    seedCases(db,JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload));
    const history=oldOrder();
    await create('buyer.cable',selection([b]),201);
    await create('buyer.both',selection([a,b]),201);
    assert.deepEqual(oldOrder(),history);
  } finally {db.close();}
  const buyer=await signIn(origin,'buyer.cable',password), both=await signIn(origin,'buyer.both',password);
  const codes=async api=>(await api('state')).state.skus.map(p=>p.sku).sort();
  assert.deepEqual(await codes(buyer),['CABLE','TOOL']);
  assert.deepEqual(await codes(both),['CABLE','HEAD','TOOL']);
  assert.deepEqual(await codes(await signIn(origin,'distributor',password)),['CABLE','HEAD','TOOL']);
  const order={date:'2026-12-01',recipientName:'Test',address1:'1 Test St',city:'Town',state:'CA',postalCode:'90001',country:'US',cod:false};
  const place=(sku,expected)=>buyer('orders/actions/create',{order:{...order,items:[{sku,qty:1}]}},expected);
  assert.match((await place('HEAD',422)).error,/供应商.*范围/);
  assert.match((await buyer('orders/actions/import',{lines:[{...order,sku:'HEAD',qty:1}]},422)).error,/供应商.*范围/);
  const chosenItem={sku:'CABLE',category:'配件',supplierId:b,qty:1};
  const choose=(api,item,status)=>api('orders/actions/create',{order:{...order,items:[item]}},status);
  const catalogOwners=(await both('state')).state.skus.map(p=>[p.sku,p.supplierId,p.supplierName]).sort();
  assert.deepEqual(catalogOwners,[['CABLE',b,'外部'],['HEAD',a,'自营'],['TOOL',a,'自营']]);
  await choose(both,{...chosenItem,supplierId:a},422);
  await choose(both,{...chosenItem,category:'工具'},422);
  await choose(buyer,{sku:'HEAD',qty:1,supplierId:a},422);
  const choice=(await choose(both,{...chosenItem,supplierName:'错误的名称'})).orderNos[0];
  const head=async()=> (await both('state')).state.orders.find(o=>o.orderNo===choice);
  assert.deepEqual([(await head()).orderSupplierId,(await head()).orderSupplierName],[b,'外部']);
  const review='orders/'+choice+'/actions/review_order', base={approved:true,operation:0,logistics:0};
  for(const source of ['warehouse','external'])assert.match((await ops(review,{...base,source},409)).error,/指定供应商/);
  assert.match((await ops(review,{...base,source:'supplier',assignments:[{sku:'CABLE',supplierId:a}]},409)).error,/下单时选择/);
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
  await choose(both,chosenItem,422);
  assert.match((await ops(review,base,409)).error,/下单选择的供应商/);
  assert.equal((await head()).orderSupplierId,b);
  assert(!(await admin('supplier-tasks')).tasks.some(t=>t.order_no===choice));
  assert.match((await place('CABLE',422)).error,/供应商.*范围/);
  const rerouted=await ops('orders/'+pending+'/actions/review_order',{approved:true,source:'supplier',operation:0,logistics:0,
    assignments:[{sku:'CABLE',supplierId:a,origin:'国内发货'}]},409);
  assert.match(rerouted.error,/供应商.*范围/);
  assert.equal((await admin('supplier-tasks')).tasks.find(t=>t.order_no===no).supplier_id,b);
  assert((await buyer('state')).state.orders.some(o=>o.orderNo===no));
  await admin('suppliers/sku-binding',{sku:'CABLE',supplierId:b,version:2});
  await admin('suppliers/'+b+'/account',{version:1,status:'停用',categories:['配件']});
  assert(!(await codes(both)).includes('CABLE'));
  await choose(both,chosenItem,422);
  assert.match((await ops(review,base,409)).error,/下单选择的供应商/);
  await create('buyer.closed',selection([b]),422);
}
runLocalSite(run).then(()=>console.log('PASS shared categories, supplier entitlement, live ownership and historical orders'))
  .catch(error=>{console.error(error);process.exitCode=1;});
