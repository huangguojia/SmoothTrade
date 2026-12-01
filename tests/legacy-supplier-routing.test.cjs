const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {readFileSync} = require('node:fs');
const {runLocalSite,signIn,setupCategoryAccess} = require('./helpers/local-site.cjs');

const orderNo = 'SO-261201-0024';
const codes = ['BA10','RT10','NJ500','CD2'];
const basePrices = [12.72,30.528,40.704,18.444];
const offsets = [['R10-S1',5.25],['R10-S2',6.5],['R11-A',4],['R11-B',7],['R11-C',5.25],['R12-D',7.25]];
function orderLines() {
  if (process.env.PF_VERIFY_ORDER_DB) {
    const db = new DatabaseSync(process.env.PF_VERIFY_ORDER_DB,{readOnly:true});
    try {
      const fields = ['sku','qty','cod','date','salePrice','distributorPrice','orderReviewStatus','paymentStatus','fulfillmentMode',
        'fulfillmentSource','fulfillmentStatus','refundBalanceUsed','refundBalanceSources','paymentDue','paidAmount','creditDebt','fxLockedAt'];
      return db.prepare('SELECT payload FROM order_lines WHERE order_no=? ORDER BY source_index').all(orderNo)
        .map(({payload})=>{const o=JSON.parse(payload);return Object.fromEntries(fields.map(k=>[k,o[k]]));});
    } finally {db.close();}
  }
  return codes.map((sku,i)=>({sku,qty:1,cod:false,date:'2026-12-01',salePrice:10,distributorPrice:10,
    orderReviewStatus:'已确认',paymentStatus:'已付款',fulfillmentMode:'warehouse',fulfillmentSource:'warehouse',
    fulfillmentStatus:'待采购',refundBalanceUsed:i?0:35.25,paidAmount:i?0:122.14,paymentDue:0,creditDebt:0,
    refundBalanceSources:i?[]:offsets.map(([orderNo,amount])=>({orderNo,amount}))}));
}

async function test(origin,password,root) {
  const [admin,ops]=await Promise.all(['admin','operations'].map(u=>signIn(origin,u,password)));
  const {state}=await admin('state'),customer=state.customers[0],category='Peptides';
  await setupCategoryAccess(admin,state,[category],customer);
  await admin('suppliers',{name:'Ti',username:'sup.ti',password,categories:[category]});
  const {id}=await admin('suppliers',{name:'Ti-1',username:'sup.ti-1',password,categories:[category],supplierType:'self_operated'});
  await ops('skus/import',{rows:codes.map(sku=>({sku,name:sku,category,currency:'USD',channel1:4,customerPrice:10,expected:null}))});
  for(const sku of codes)await admin('suppliers/sku-binding',{sku,supplierId:id,version:0});
  const [own,other]=await Promise.all(['sup.ti-1','sup.ti'].map(u=>signIn(origin,u,password)));
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try {
    const snapshot=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const input=orderLines();
    assert.deepEqual(input.map(o=>o.sku),codes);
    assert.deepEqual(input[0].refundBalanceSources.map(({orderNo,amount})=>[orderNo,amount]),offsets);
    snapshot.orders.push(...input.map(o=>({...o,orderNo,distributor:customer.name,recipientName:'测试收件人',
      address1:'Test',city:'Test',state:'CA',country:'US',postalCode:'90001',orderStatus:'已确认'})));
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(snapshot));
    const read=()=>db.prepare('SELECT payload FROM order_lines WHERE order_no=? ORDER BY source_index').all(orderNo).map(r=>JSON.parse(r.payload));
    const funding=()=>read().map(o=>[o.paidAmount,o.refundBalanceUsed,o.refundBalanceSources,o.creditDebt,o.paymentDue,o.paymentStatus,o.fxLockedAt]);
    const original=funding(), initial=read();
    assert.equal(initial[0].paidAmount,122.14);
    assert.equal(initial[0].paymentDue,0);
    const path='orders/'+orderNo+'/actions/set_fulfillment_source',body={source:'supplier',reason:'历史未发货订单按 SKU 归属补派'};
    assert.match((await ops(path,body,409)).error,/采购价/);
    assert.deepEqual(read(),initial);
    const rate={supplierId:id,currency:'USD',origin:'国内发货',version:0};
    const requests='suppliers/sku-requests';
    for(const [i,sku] of codes.entries()){
      const expected={name:sku,category,currency:'USD',supplyPrice:4,specType:'',classifications:[],imageUpdatedAt:''};
      const request=await own(requests,{...expected,kind:'edit',sku,expected,supplyPrice:basePrices[i]});
      await ops(requests+'/'+request.id+'/review',{decision:'approve'});
    }
    // Upgrade the very same four approved records from the format that predated price ownership.
    const oldState=JSON.parse(db.prepare('SELECT payload FROM app_state WHERE id=1').get().payload);
    for(const p of oldState.skus)delete p.basePriceSupplierId;
    db.prepare('UPDATE app_state SET payload=? WHERE id=1').run(JSON.stringify(oldState));
    db.exec(readFileSync(join(__dirname,'../drizzle/0036_sku_base_price_owner.sql'),'utf8'));
    const preview=async()=>(await ops('suppliers/prices?orderNo='+orderNo)).products;
    const products=await preview();
    for(const [i,sku] of codes.entries()){
      const {quotes}=products.find(p=>p.sku===sku);
      assert.equal(quotes['国内发货'].unitPrice,basePrices[i]);
      assert.equal(quotes['国内发货'].source,'base');
      assert.deepEqual(quotes['国外发货'],quotes['国内发货']);
    }
    assert.match((await ops(path,body,409)).error,/运费/);
    assert.deepEqual(read(),initial);
    assert.equal((await own('supplier-tasks')).tasks.length,0);
    await admin('suppliers/shipping-rates',{...rate,shipping:2});
    // A zero foreign override must win there only; the other three fall back independently.
    await ops('suppliers/prices',{...rate,sku:'BA10',origin:'国外发货',currency:'CNY',unitPrice:0});
    const {quotes}= (await preview()).find(p=>p.sku==='BA10');
    assert.deepEqual([quotes['国外发货'].source,quotes['国外发货'].currency,quotes['国外发货'].unitPrice],['origin','CNY',0]);
    assert.equal(quotes['国内发货'].unitPrice,12.72);
    const stale=products.map(p=>({sku:p.sku,supplierId:id,origin:'国内发货',expectedPrice:{...p.quotes['国内发货']}}));
    stale[0].expectedPrice.unitPrice++;
    assert.match((await ops(path,{...body,assignments:stale},409)).error,/采购价已变化/);
    assert.deepEqual(read(),initial);
    await ops(path,body);
    await ops(path,body,409);
    const [task]=(await own('supplier-tasks')).tasks;
    assert.equal(task.order_no,orderNo);
    assert.equal(task.status,'待接单');
    assert.deepEqual(task.payload.items.map(o=>o.sku),codes);
    assert.equal((await other('supplier-tasks')).tasks.length,0);
    const [bill]=(await own('suppliers/finance')).records;
    assert.equal(bill.bill.goods_cents,10239);
    assert.equal(bill.bill.total_cents,10439);
    assert.deepEqual(bill.bill.items.map(i=>[i.unitPrice,i.totalCents]),[[12.72,1272],[30.528,3053],[40.704,4070],[18.444,1844]]);
    const locked=read();
    await ops('suppliers/prices',{...rate,sku:'BA10',unitPrice:17});
    assert.deepEqual(read(),locked);
    assert.equal((await own('suppliers/finance')).records[0].bill.total_cents,10439);
    assert.equal(db.prepare('SELECT count(*) n FROM supplier_tasks WHERE order_no=?').get(orderNo).n,1);
    assert.equal(db.prepare('SELECT count(*) n FROM supplier_bill_events WHERE task_id=? AND action=?').get(task.id,'auto_generate').n,1);
    assert.deepEqual(funding(),original);
    await own('suppliers/finance/'+task.id,{action:'difference',version:bill.bill.version,currency:'USD',origin:'国内发货',
      items:bill.bill.items.map(i=>({sku:i.sku,unitPrice:String(i.unitPrice)})),shipping:2,other:1,note:'仅测试其他费用'});
    const revised=(await own('suppliers/finance')).records[0].bill;
    assert.equal(revised.proposed.total,10539);
    assert.deepEqual(revised.proposed.items,bill.bill.items);
    console.log('PASS '+orderNo+' historical reassignment: one task and bill, six offsets and prior payment preserved');
  } finally {db.close();}
}
runLocalSite(test).catch(e=>{console.error(e);process.exitCode=1;});
