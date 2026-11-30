const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {randomUUID} = require('node:crypto');
const {runLocalSite,signIn,proof} = require('./helpers/local-site.cjs');
const {setupCodSite} = require('./helpers/cod-site.cjs');
const {seedCases} = require('./statement-reversal-journey.test.cjs');

async function run(origin,password,root) {
  const admin = await signIn(origin,'admin',password);
  const {buyer,ops,stock,create,date,sku,report} = await setupCodSite(origin,password);
  await stock('COLLECTION-STOCK',3);
  const existing = await create('OLD-FEE',20);
  const db = new DatabaseSync(join(root,'db','profitflow.db'));
  try {
    const raw = () => JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const headers = () => db.prepare('SELECT order_no,version,lines_snapshot FROM order_headers ORDER BY order_no').all();
    const state = raw();
    state.customers[0].codOutstandingLimit = 110;
    state.customers.push({...state.customers[0],id:'disabled',account:'disabled',name:'Disabled',allowCod:false,allowedCollectionMethods:[]});
    seedCases(db,state);
    const orders = headers();
    const make = (before,after,action,orderNo) => ({changes:[{field:'collectionMethodConfig',before,after}],
      auditLogs:[{action,orderNo,detail:'核对收款渠道合同'}]});
    const edit = '修改全局代收方式', add = '新增全局代收方式';
    const old = raw().collectionMethodConfig, changed = {PayPal:{rate:4,fixed:0.5}};
    const patch = make(old,changed,edit,'PayPal');
    await ops('state/changes',patch,403);
    await admin('state/changes',make(old,{PayPal:{rate:101,fixed:0.5}},edit,'PayPal'),422);
    await admin('state/changes',patch);
    await admin('state/changes',patch,409);
    assert.deepEqual(headers(),orders);

    // Replay the request of a previously open tab. Its broad copies must never replace current records.
    const visible = (await admin('state')).state;
    const renamed = {'PayPal 国内':changed.PayPal};
    const legacy = make(changed,renamed,edit,'PayPal');
    const lines = visible.orders.filter(o=>o.orderNo===existing);
    legacy.changes.push({field:'orders',key:existing,before:lines,after:lines.map(o=>({...o,collectionMethod:'PayPal 国内'}))});
    for (const c of visible.customers) legacy.changes.push({field:'customers',key:c.id,before:[c],
      after:[{...c,allowedCollectionMethods:Object.keys(renamed),contact:c.contact || '—'}]});
    legacy.auditLogs.push({...legacy.auditLogs[0]});
    const badOrder = structuredClone(legacy);
    badOrder.changes[1].after[0].feeRate = 99;
    await admin('state/changes',badOrder,422);
    const badCustomer = structuredClone(legacy);
    badCustomer.changes[2].after[0].codLimit = 999999;
    await admin('state/changes',badCustomer,422);
    await admin('state/changes',legacy);
    const saved = raw();
    assert.deepEqual(saved.orders,state.orders.map(o=>o.collectionMethod==='PayPal'?{...o,collectionMethod:'PayPal 国内'}:o));
    assert.deepEqual(headers().filter(o=>o.order_no!==existing),orders.filter(o=>o.order_no!==existing));
    assert.deepEqual(saved.customers.find(c=>c.id==='disabled').allowedCollectionMethods,[]);
    assert.equal(saved.auditLogs.filter(l=>l.action===edit && l.orderNo==='PayPal').length,2);
    await admin('state/changes',make(renamed,{...renamed,'paypal 国内':{rate:1,fixed:0}},add,'paypal 国内'),422);
    const expanded = {...renamed,Wire:{rate:1,fixed:0}};
    await admin('state/changes',make(renamed,expanded,add,'Wire'));
    for (const read of [buyer,ops]) assert.deepEqual((await read('state')).state.collectionMethodConfig,expanded);
    const buyerState = (await buyer('state')).state;
    assert.deepEqual(buyerState.customers[0].allowedCollectionMethods,Object.keys(expanded));
    assert(buyerState.distributorStatement.some(r=>r.orderNo==='R9-S1'));
    assert.deepEqual(raw().customers.find(c=>c.id==='disabled').allowedCollectionMethods,[]);
    const prior = buyerState.orders.find(o=>o.orderNo===existing);
    assert.deepEqual([prior.collectionMethod,prior.feeRate,prior.fixedFee,prior.collectionFee],['PayPal 国内',5,1,2]);
    const draft = {date,referenceNo:'NEW-FEE',cod:true,collectionAmount:20,collectionMethod:'PayPal 国内',items:[{sku,qty:1}],
      recipientName:'Test',address1:'1 Main St',city:'Test City',state:'CA',postalCode:'90001',country:'US'};
    const overLimit = await buyer('orders/actions/create',{order:{...draft,collectionAmount:80}},422);
    assert.match(overLimit.error,/未结算代收额度不足/);
    const requestId = randomUUID();
    const duplicate = await buyer('orders/actions/create',{requestId,order:draft,payment:{amount:20,method:'Bank',
      reference:'R9-S1-IN',proof:await buyer('order-draft-proof',proof('legacy-ref',requestId))}},409);
    assert.match(duplicate.error,/付款流水号已用于其他订单/);
    const beforeNewOrder = headers();
    const created = await buyer('orders/actions/create',{order:draft});
    const current = created.state.orders.find(o=>o.orderNo===created.orderNos[0]);
    assert.deepEqual([current.feeRate,current.fixedFee,(await report(current.orderNo)).feeIncome],[4,0.5,1.3]);
    assert.deepEqual(headers().filter(row=>row.order_no!==current.orderNo),beforeNewOrder);
  } finally {db.close();}
}
runLocalSite(run).then(()=>console.log('PASS collection rule changes, legacy retries, order snapshots and new fees'))
  .catch(error=>{console.error(error);process.exitCode=1;});
