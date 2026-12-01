const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {signIn, proof, runLocalSite, setupCategoryAccess} = require('./helpers/local-site.cjs');

async function run(origin,password){
  const [admin,ops,buyer,finance]=await Promise.all(['admin','operations','distributor','finance'].map(u=>signIn(origin,u,password)));
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const platform={name:'平台库存商',username:'sup.split.platform',mode:'platform',category:'甲类',sku:'PLAT-A',qty:3,unit:8,freight:4,sale:15,origin:'国内发货',due:2800};
  const external={name:'外部库存商',username:'sup.split.external',mode:'external',category:'乙类',sku:'EXT-B',qty:2,unit:11,freight:3,sale:20,origin:'国外发货',due:2500};
  const vendors=[platform,external],categories=vendors.map(v=>v.category);
  const {state}=await admin('state'),customer=state.customers[0];
  await setupCategoryAccess(admin,state,categories,customer);
  for(const [category,operation,logistics] of [[platform.category,2,1],[external.category,1,10]]){
    await admin('category-fees',{category,expected:null,settings:{operation,logistics},reason:'分销商按单收费验收'});
  }
  for(const v of vendors){
    const account=await admin('suppliers',{name:v.name,username:v.username,password,inventoryMode:v.mode,supplierType:v===platform?'self_operated':'external',categories:[v.category]});
    v.id=account.id;
    v.api=await signIn(origin,v.username,password);
    const request=await v.api('suppliers/sku-requests',{kind:'create',sku:v.sku,name:v.sku,category:v.category,currency:'USD',supplyPrice:v.unit,
      originPrices:{[v.origin]:{unitPrice:v.unit,currency:'USD',version:0}}});
    await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:v.sale});
    await admin('suppliers/shipping-rates',{supplierId:v.id,origin:v.origin,shipping:v.freight,currency:'USD',version:0});
    const stock=(await v.api('state')).state;
    assert.deepEqual([stock.purchases.length,stock.orders.length],[0,0]);
  }

  const requestId=randomUUID(),receipt=await buyer('order-draft-proof',proof('split-buyer',requestId));
  const {orderNos}=await buyer('orders/actions/create',{requestId,order:{referenceNo:'MIXED-STOCK',date,recipientName:'Split Buyer',address1:'1 Test Street',
    city:'Test City',state:'CA',postalCode:'90001',country:'US',cod:false,items:vendors.map(v=>({sku:v.sku,qty:v.qty}))},
    payment:{amount:97,method:'Bank Transfer',reference:'SPLIT-BUYER',proof:receipt,proofs:[receipt]}});
  assert.equal(orderNos.length,1);
  const [orderNo]=orderNos,action='orders/'+orderNo+'/actions/';
  const orderLines=async actor=>(await actor('state')).state.orders.filter(o=>o.orderNo===orderNo);
  const buyerFees=async()=>{
    const lines=await orderLines(buyer);
    const goods=lines.reduce((sum,line)=>sum+line.qty*line.distributorPrice,0);
    const operation=lines.reduce((sum,line)=>sum+line.operationFeeSnapshot,0);
    const logistics=lines.reduce((sum,line)=>sum+line.logisticsFeeSnapshot,0);
    assert.deepEqual([goods,operation,logistics,goods+operation+logistics],[85,2,10,97]);
    return {operation,logistics};
  };
  const charges=await buyerFees();
  for(const source of ['warehouse','external']){
    await ops(action+'review_order',{approved:true,source,...charges},409);
    assert.equal((await ops('supplier-tasks')).tasks.length,0);
  }
  await ops(action+'review_order',{approved:true,...charges,confirmPayment:false,source:'supplier',
    assignments:vendors.map(v=>({sku:v.sku,supplierId:v.id,origin:v.origin}))});
  await ops(action+'payment_review',{approved:true,paid:97,paymentReference:'SPLIT-BUYER'});
  const center='supplier-settlements';
  async function assertQueue(v,group,expected){
    const {shipping}=await v.api('supplier-tasks');
    assert.deepEqual(shipping[group],{taskIds:expected?[v.task]:[],taskCount:expected,itemCount:expected*v.qty});
  }
  for(const v of vendors){
    const {tasks}=await v.api('supplier-tasks');
    assert.equal(tasks.length,1);
    const [task]=tasks;
    assert.deepEqual([task.order_no,task.supplier_id,task.inventoryMode,task.status],[orderNo,v.id,v.mode,'待接单']);
    assert.deepEqual(task.payload.items.map(i=>[i.sku,i.qty]),[[v.sku,v.qty]]);
    v.task=task.id;
    const records=(await v.api('suppliers/finance')).records;
    assert.equal(records.length,1);
    const bill=records[0].bill;
    assert.deepEqual([bill.goods_cents,bill.shipping_cents,bill.total_cents,bill.origin],[v.unit*v.qty*100,v.freight*100,v.due,v.origin]);
    assert.deepEqual(bill.items.map(i=>[i.sku,i.qty,i.unitCents]),[[v.sku,v.qty,v.unit*100]]);
    await v.api('suppliers/finance/'+task.id,{action:'acknowledge',version:bill.version});
  }
  async function progress(platformStatus,externalStatus,shortage){
    const rows=(await ops('supplier-tasks?view=fulfillment')).fulfillment.filter(r=>r.orderNo===orderNo);
    assert.equal(rows.length,2);
    for(const [v,expected] of [[platform,platformStatus],[external,externalStatus]]){
      const r=rows.find(r=>r.taskId===v.task);
      assert.deepEqual([r.supplierId,r.inventoryMode,r.progress],[v.id,v.mode,expected]);
      assert.deepEqual(r.shortages,v===platform && shortage?[{sku:v.sku,required:3,available:0,missing:3}]:[]);
    }
  }
  async function send(v,tracking,expected=200){
    const task=(await v.api('supplier-tasks')).tasks.find(t=>t.id===v.task);
    const body={action:'ship',carrier:'UPS',trackingNo:tracking,version:task.version};
    const result=await v.api('supplier-tasks/'+v.task+'/action',body,expected);
    if(expected===200)await v.api('supplier-tasks/'+v.task+'/action',body,409);
    return result;
  }
  async function checkStock(qty,issued){
    const products=(await ops('suppliers/catalog')).products;
    assert.equal(products.find(p=>p.sku===platform.sku).availableQty,qty);
    assert.equal(products.find(p=>p.sku===external.sku).availableQty,null);
    for(const v of vendors){
      const book=(await v.api('state')).state,issues=book.orders.filter(o=>o.taskId);
      assert.deepEqual(issues.map(o=>[o.taskId,o.sku,o.qty,o.costCents]),v===platform && issued?[[v.task,v.sku,3,1500]]:[]);
      assert.deepEqual((await v.api(center)).stockCosts,v===platform && issued?{USD:1500}:{});
      if(v===external)assert.equal(book.purchases.length,0);
    }
  }
  async function checkBeforeReceipt(){
    for(const v of vendors){
      const d=await v.api(center);
      assert.deepEqual(d.available,[]);
      assert.equal(d.excluded.find(r=>r.taskId===v.task).reason,'尚未完成签收');
      await v.api(center+'/create',{taskIds:[v.task],requestId:randomUUID()},409);
    }
  }
  await progress('待接单','待接单',true);
  for(const v of vendors)await assertQueue(v,'pending',1);
  await checkStock(0,false);
  await send(external,'EXT-PARCEL');
  for(const group of ['shippedToday','shippedMonth','inTransit'])await assertQueue(external,group,1);
  await assertQueue(platform,'shippedToday',0);
  await assertQueue(platform,'pending',1);
  await assertQueue(external,'pending',0);
  await progress('待接单','已发货',true);
  const extIssues=(await external.api('state')).state.orders.filter(o=>o.taskId===external.task);
  const stockView=async()=>(await ops('suppliers/catalog')).products.find(p=>p.sku===platform.sku).availableQty;
  const afterExternal=await stockView();
  assert.equal(afterExternal,0);
  console.log('FL01',orderNo,JSON.stringify([extIssues.reduce((n,o)=>n+o.qty,0),afterExternal]));
  for(const actor of [ops,buyer]){
    const lines=await orderLines(actor);
    assert.equal(lines.length,2);
    assert(lines.every(o=>o.fulfillmentStatus==='待发货'));
    assert.equal(lines.find(o=>o.sku===external.sku).trackingNo,'EXT-PARCEL');
    assert(!lines.find(o=>o.sku===platform.sku).trackingNo);
  }
  await ops(action+'delivery',{},409);
  await buyer(action+'request_cancel',{reason:'已有包裹发出'},409);
  await checkBeforeReceipt();
  assert.match((await send(platform,'PLAT-PARCEL',409)).error,/可用库存 0/);
  await checkStock(0,false);
  await platform.api('state/changes',{changes:[{field:'purchases',key:'STOCK-5',before:[],
    after:[{poNo:'STOCK-5',date,sku:platform.sku,qty:5,price:5,currency:'USD',status:'已入库'}]}],auditLogs:[]});
  await progress('待接单','已发货',false);
  await checkStock(5,false);
  const beforePlatform=await stockView();
  await send(platform,'PLAT-PARCEL');
  await assertQueue(platform,'shippedToday',1);
  await progress('已发货','已发货',false);
  await checkStock(2,true);
  const ownIssues=(await platform.api('state')).state.orders.filter(o=>o.taskId===platform.task);
  const delta=beforePlatform-await stockView();
  assert.equal(delta,3);
  console.log('FL02',orderNo,JSON.stringify([ownIssues.reduce((n,o)=>n+o.qty,0),delta]));
  await checkBeforeReceipt();
  for(const v of vendors){
    const o=(await orderLines(ops)).find(o=>o.sku===v.sku);
    assert.deepEqual([o.fulfillmentStatus,o.trackingNo],['已发货',v===platform?'PLAT-PARCEL':'EXT-PARCEL']);
  }
  const platformTask=async()=>(await platform.api('supplier-tasks')).tasks.find(t=>t.id===platform.task);
  const initialShipment=(await platformTask()).firstShippedAt;
  assert(initialShipment);
  const changeTracking='supplier-tasks/'+platform.task+'/action';
  await platform.api(changeTracking,{action:'exception',version:(await platformTask()).version,note:'原运单有误'});
  await assertQueue(platform,'exceptions',1);
  await assertQueue(platform,'inTransit',1);
  const correction={action:'ship',version:(await platformTask()).version,carrier:'UPS',trackingNo:'PLAT-CORRECTED'};
  await ops(changeTracking,correction);
  await ops(changeTracking,correction,409);
  assert.equal((await platformTask()).firstShippedAt,initialShipment);
  await assertQueue(platform,'exceptions',0);
  await assertQueue(platform,'shippedToday',1);
  await checkStock(2,true);
  for(const v of vendors){
    const line=(await orderLines(buyer)).find(o=>o.sku===v.sku);
    assert.equal(line.trackingNo,v===platform?'PLAT-CORRECTED':'EXT-PARCEL');
    assert.equal((await v.api('suppliers/finance')).records[0].bill.total_cents,v.due);
  }
  console.log('FL04',orderNo,'买方运单 PLAT-CORRECTED / EXT-PARCEL，平台期末库存 2，两家应付保持原额');
  await ops(action+'delivery',{});
  for(const v of vendors){
    await assertQueue(v,'inTransit',0);
    await assertQueue(v,'deliveredMonth',1);
    await assertQueue(v,'shippedMonth',1);
  }
  await progress('已签收','已签收',false);
  assert((await orderLines(buyer)).every(o=>o.fulfillmentStatus==='已签收' && o.deliveredAt));
  await finance(action+'finance_reconcile',{});
  const rec=(await finance('finance/records')).records.find(r=>r.orderNo===orderNo);
  await buyerFees();
  assert.deepEqual([rec.products,rec.operation,rec.logisticsCharge,rec.receivable,rec.settled],[85,2,10,97,97]);
  assert.deepEqual([rec.productCost,rec.logistics,rec.totalCost],[46,7,53]);
  const available=(await ops(center)).available.filter(r=>r.orderNo===orderNo);
  assert.equal(available.length,2);
  for(const v of vendors){
    const other=v===platform?external:platform;
    const own=(await v.api(center)).available;
    assert.equal(own.length,1);
    assert.deepEqual([own[0].taskId,own[0].supplierId,own[0].amount,own[0].shipping],[v.task,v.id,v.due,v.freight*100]);
    assert.equal(available.find(r=>r.taskId===v.task).amount,v.due);
    const claim={taskIds:[v.task],versions:{[v.task]:own[0].billVersion},requestId:randomUUID()};
    await other.api(center+'/create',claim,403);
    const batch=await v.api(center+'/create',claim);
    v.batch=batch.id;
    await v.api(center+'/create',{...claim,requestId:randomUUID()},409);
    const path=center+'/'+batch.id;
    await other.api(path,undefined,404);
    const {version}=(await ops(path)).batch;
    await ops(path+'/action',{action:'approve',version});
  }
  assert.notEqual(platform.batch,external.batch);
  async function balance(v,status,paid,arrived){
    for(const actor of [v.api,ops,finance]){
      const d=await actor(center+'/'+v.batch),b=d.batch;
      assert.deepEqual([b.supplier_id,b.status,b.total_cents,b.paid_cents,b.remaining_cents,b.confirmed_cents],[v.id,status,v.due,paid,v.due-paid,arrived]);
      assert.deepEqual(d.items.map(i=>[i.task_id,i.order_no,i.amount_cents,i.paid_cents]),[[v.task,orderNo,v.due,paid]]);
      assert(d.allocations.every(a=>a.task_id===v.task));
    }
  }
  for(const v of [external,platform]){
    const path=center+'/'+v.batch,reference='PAY-'+v.sku;
    const attachment=await finance(path+'/proof',proof(reference));
    const payment={action:'pay',amount:v.due/100,requestId:randomUUID(),reference,proofs:[attachment],version:(await finance(path)).batch.version};
    await finance(path+'/action',payment);
    await finance(path+'/action',payment);
    await balance(v,'待确认到账',v.due,0);
    const d=await v.api(path);
    assert.equal(d.payments.length,1);
    const [p]=d.payments;
    await v.api(path+'/action',{action:'confirm',version:d.batch.version,paymentId:p.id,paymentVersion:p.version});
    await balance(v,'已结清',v.due,v.due);
    if(v===external)await balance(platform,'待付款',0,0);
  }
  await checkStock(2,true);
  return orderNo;
}

if(require.main===module)runLocalSite(run).then(()=>console.log('PASS mixed inventory modes on one order, split shipment, stock, receipt and independent settlement'))
 .catch(e=>{console.error(e);process.exitCode=1;});
module.exports={run};
