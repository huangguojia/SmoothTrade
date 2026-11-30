const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { signIn, proof, runLocalSite } = require('./helpers/local-site.cjs');

async function trade(origin, password,supplierType,externalInventory=false) {
  const [admin, ops, buyer, finance] = await Promise.all(
    ['admin','operations','distributor','finance'].map(name => signIn(origin, name, password)),
  );
  const category = '测试直发', sku = 'FLOW-BOX';
  const {state} = await admin('state');
  const customer = state.customers[0];
  await admin('state/changes', {changes:[
    {field:'categories', before:state.categories, after:[category]},
    {field:'assignedCategories', before:state.assignedCategories, after:[category]},
    {field:'customers', key:customer.id, before:[customer], after:[{...customer, category, categories:[category], visibleCategories:[category]}]},
  ], auditLogs:[]});
  const externalOnCreate=externalInventory && supplierType==='external';
  const {id:supplierId} = await admin('suppliers', {name:'测试供货商', username:'sup.flow', password, supplierType,...(externalOnCreate?{inventoryMode:'external'}:{}),categories:[category]});
  let supplier = await signIn(origin, 'sup.flow', password);
  async function inventoryMode(mode){
    const a=(await admin('suppliers')).accounts.find(a=>a.id===supplierId);
    await ops('suppliers/'+supplierId+'/account',{version:a.version,inventoryMode:mode},403);
    await admin('suppliers/'+supplierId+'/account',{version:a.version,inventoryMode:'invalid'},422);
    await admin('suppliers/'+supplierId+'/account',{version:a.version,inventoryMode:mode});
    await admin('suppliers/'+supplierId+'/account',{version:a.version,inventoryMode:a.inventoryMode},409);
    supplier=await signIn(origin,'sup.flow',password);
  }
  assert.equal((await admin('suppliers')).accounts.find(a=>a.id===supplierId).inventoryMode,externalOnCreate?'external':'platform');
  await admin('supplier-settlements/terms', {supplierId, version:0, mode:'days', days:0});
  const dispatchOrigin=supplierType==='external'?'国外发货':'国内发货';
  const otherOrigin=dispatchOrigin==='国内发货'?'国外发货':'国内发货';
  const {id:priceRequest}=await supplier('suppliers/sku-requests',{kind:'create',sku,name:'测试商品',category,currency:'USD',supplyPrice:6,
    originPrices:{[dispatchOrigin]:{currency:'USD',unitPrice:8,version:0},[otherOrigin]:{currency:'USD',unitPrice:55,version:0}}});
  await ops('suppliers/sku-requests/'+priceRequest+'/review',{decision:'approve',customerPrice:15});
  const price = {sku, supplierId, currency:'USD', origin:dispatchOrigin, version:0};
  await admin('suppliers/shipping-rates', {...price, shipping:3});
  await admin('suppliers/shipping-rates', {...price, origin:otherOrigin, currency:'USD', shipping:22});

  const date = new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'});
  const {state:catalog} = await buyer('state');
  const product = catalog.skus.find(s => s.sku === sku);
  assert.equal(product.customerPrice, 15);
  assert.equal(product.availableQty, externalOnCreate?null:0);
  const quoteId = randomUUID(), requestId = randomUUID();
  await buyer('quote-history', {id:quoteId, kind:'quote', payload:{
    number:'Q-FLOW', date, validUntil:date, customer:'Test Buyer', seller:'Test Seller',
    shipping:0, discount:0, taxRate:0, items:[{sku, name:product.name, qty:2, giftQty:1, unitPrice:product.customerPrice, price:45, currency:'USD'}],
  }});
  const {record:quote} = await buyer('quote-history/' + quoteId);
  assert.equal(quote.payload.trial.goodsIncome, 45);
  assert.equal(quote.payload.trial.productCost, 30);
  const receipt = await buyer('order-draft-proof', proof('buyer-payment', requestId));
  const submission = {requestId, sourceHistoryId:quoteId, expectedPrices:{[sku]:{price:15,currency:'USD'}},
    order:{date, referenceNo:'FLOW-01', recipientName:'Test Recipient', address1:'1 Test St', city:'Test City', state:'CA', postalCode:'90001', country:'US', cod:false, items:quote.payload.items.map(i => ({sku:i.sku,qty:i.qty}))},
    payment:{amount:35, method:'Bank Transfer', reference:'FLOW-RECEIPT', proof:receipt, proofs:[receipt]},
  };
  const {orderNos:[orderNo]} = await buyer('orders/actions/create', submission);
  assert.deepEqual((await buyer('orders/actions/create', submission)).orderNos, [orderNo]);
  assert.deepEqual((await buyer('quote-history/' + quoteId)).record.orderNos, [orderNo]);
  const line = data => data.state.orders.find(o => o.orderNo === orderNo);
  const action = 'orders/' + orderNo + '/actions/';
  const created = line(await buyer('state'));
  assert.equal(created.qty, 2);
  assert.equal(created.fulfillmentMode, 'supplier');
  assert.equal(created.orderReviewStatus, '待运营审核');
  const reviewed = line(await ops(action + 'review_order', {approved:true, operation:2, logistics:3, confirmPayment:false,
    source:'supplier', assignments:[{sku, supplierId, origin:dispatchOrigin}]}));
  assert.equal(reviewed.paymentStatus, '审核中');
  assert.equal(reviewed.supplierPurchaseSnapshot.origin,dispatchOrigin);
  assert.equal(reviewed.supplierPurchaseSnapshot.unitCents,800);
  const tasks = async () => (await supplier('supplier-tasks')).tasks.filter(t => t.order_no === orderNo);
  assert.equal((await tasks()).length, 0, 'Review must not release the supplier task before payment');
  const released = line(await ops(action + 'payment_review', {approved:true, paid:35, paymentReference:'FLOW-RECEIPT'}));
  assert.equal(released.fulfillmentStatus, '待发货');
  assert.equal(released.paymentDue, 0);
  const follow = async () => {
    const view = await ops('supplier-tasks?view=fulfillment');
    const rows = view.fulfillment.filter(row => row.orderNo === orderNo);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].supplierId, supplierId);
    return rows[0];
  };
  assert.equal((await supplier('supplier-tasks?view=fulfillment')).fulfillment, undefined);
  const [task] = await tasks();
  assert.equal(task.status, '待接单');
  const {records:bills} = await supplier('suppliers/finance');
  const bill = bills.find(b => b.taskId === task.id).bill;
  assert.equal(bill.origin,dispatchOrigin);assert.equal(bill.total_cents,1900);
  assert.equal(bills.find(b=>b.taskId===task.id).status,'待供应商核对','分销商付款通过后，供应商仍须核对本方应收');
  await supplier('suppliers/finance/' + task.id, {action:'acknowledge', version:bill.version});
  const payable=(await ops('suppliers/finance')).records.find(r=>r.taskId===task.id);
  assert.equal(payable.status,'已确认','锁价账单双方无差异时无需重复审核');assert.equal(payable.payment,null);
  assert.equal(line(await buyer('state')).paymentStatus,released.paymentStatus);
  const beforeShipping = await supplier('supplier-settlements');
  assert(!beforeShipping.available.some(r => r.orderNo === orderNo));
  const shipping={action:'ship',version:(await tasks())[0].version,carrier:'UPS',trackingNo:'TEST-FLOW-01'};
  await ops('supplier-tasks/'+task.id+'/action',shipping,403);
  if(!externalOnCreate){
    assert.match((await supplier('supplier-tasks/'+task.id+'/action',{...shipping,inventoryMode:'external'},409)).error,/可用库存/);
    assert.deepEqual((await follow()).shortages,[{sku,required:2,available:0,missing:2}]);
    if(externalInventory)await inventoryMode('external');
  }
  if(externalInventory){
    assert.deepEqual((await follow()).shortages,[]);
    assert.equal((await follow()).inventoryMode,'external');
    await supplier('supplier-tasks/'+task.id+'/action',{...shipping,trackingNo:''},422);
  }
  const updateTask = async (actor, fields) => actor('supplier-tasks/'+task.id+'/action', {
    version:(await tasks())[0].version, ...fields,
  });
  await updateTask(supplier, {action:'exception',issueKind:'申报缺货',note:'补货途中'});
  assert.equal((await follow()).exception,'申报缺货');
  assert.equal((await follow()).note,'补货途中');
  await updateTask(ops, {action:'resume',note:'已联系补货'});
  assert.equal((await follow()).progress,'备货中');
  assert.equal((await follow()).exception,'');
  if(!externalInventory)await supplier('state/changes',{changes:[{field:'purchases',key:'OPEN',before:[],after:[{poNo:'OPEN',sku,qty:5,price:3,status:'已入库',currency:'USD',date}]}],auditLogs:[]});
  if(externalInventory && !externalOnCreate)await supplier('state/changes',{changes:[{field:'purchases',key:'OLD-STOCK',before:[],
    after:[{poNo:'OLD-STOCK',sku,qty:1,price:4,status:'已入库',currency:'USD',date}]}],auditLogs:[]});
  assert.deepEqual((await follow()).shortages,[]);
  await supplier('supplier-tasks/' + task.id + '/action', {action:'ship', version:(await tasks())[0].version, carrier:'UPS', trackingNo:'TEST-FLOW-01'});
  const shipped = line(await buyer('state'));
  assert.equal(shipped.trackingNo, 'TEST-FLOW-01');
  assert.equal(shipped.fulfillmentStatus, '已发货');
  for(const actor of [ops,supplier]){
    const row=(await actor('suppliers/catalog')).products.find(p=>p.sku===sku);
    assert.equal(row.availableQty,externalInventory?null:3);
    assert.equal(row.inventoryMode,externalInventory?'external':'platform');
  }
  assert.equal((await follow()).progress,'已发货');
  if(externalInventory){
    assert.equal((await buyer('state')).state.skus.find(s=>s.sku===sku).availableQty,null);
    await supplier('supplier-tasks/'+task.id+'/action',shipping,409);
    await inventoryMode('platform');
    assert.equal((await tasks())[0].inventoryMode,'external','The first shipment retains its recorded mode');
    const row=(await supplier('suppliers/catalog')).products.find(p=>p.sku===sku);
    assert.equal(row.availableQty,externalOnCreate?0:1,'The external dispatch leaves the platform ledger intact');
  }
  await updateTask(ops, {action:'return',note:'物流单号需更正'});
  assert.equal((await follow()).exception,'物流异常');
  assert.equal((await follow()).trackingNo,'TEST-FLOW-01');
  await updateTask(ops, {action:'ship',carrier:'UPS',trackingNo:'TEST-FLOW-02',note:'承运商已核实'});
  assert.equal((await follow()).exception,'');
  assert.equal((await follow()).trackingNo,'TEST-FLOW-02');
  assert.equal(line(await ops(action + 'delivery', {})).fulfillmentStatus, '已签收');
  assert.equal((await follow()).progress,'已签收');
  assert(line(await finance(action + 'finance_reconcile', {})).financeReconciled);
  const record = (await finance('finance/records')).records.find(r => r.orderNo === orderNo);
  assert.deepEqual([record.receivable,record.settled,record.remaining,record.productCost,record.logistics,record.totalCost,record.profit], [35,35,0,16,3,19,16]);

  const {available,stockCosts} = await supplier('supplier-settlements');
  assert.deepEqual(stockCosts,externalInventory?{}:{USD:600});
  const issued=(await supplier('state')).state.orders.filter(x=>x.taskId===task.id);
  assert.deepEqual(issued.map(x=>[x.qty,x.costCents]),externalInventory?[]:[[2,600]]);
  const eligible = available.find(r => r.orderNo === orderNo);
  assert.equal(eligible.amount, 1900);
  await ops('suppliers/finance/'+task.id,{action:'pay',version:eligible.billVersion,reference:'RETIRED-ORDER-PAY'},403);
  const claim = {requestId:randomUUID(), taskIds:[task.id], versions:{[task.id]:eligible.billVersion}};
  async function checkSettlement(id,status,paid,remaining,confirmed,issue,canApply=false) {
    for (const actor of [ops,finance,supplier]) {
      const center=await actor('supplier-settlements');
      const detail=await actor('supplier-settlements/'+id);
      const listEntry=center.batches.find(b=>b.id===id);
      assert(listEntry);
      for (const b of [listEntry,detail.batch]) {
        assert.deepEqual([b.status,b.total_cents,b.paid_cents,b.remaining_cents,b.confirmed_cents,b.issue_cents],
          [status,1900,paid,remaining,confirmed,issue]);
        assert.equal(b.unpaidSchedule.reduce((sum,item)=>sum+item.amount,0),remaining);
      }
      assert.equal(center.available.some(r=>r.taskId===task.id),canApply);
      const ledger=center.payments.filter(p=>p.batch_id===id);
      for(const payments of [ledger,detail.payments]){
        const total=(rows,key)=>rows.reduce((sum,p)=>sum+p[key],0);
        assert.equal(total(payments,'effective_cents'),paid);
        assert.equal(total(payments,'arrived_cents'),confirmed);
        assert.equal(total(payments.filter(p=>p.receipt_status==='异常'),'outstanding_cents'),issue);
      }
      assert.equal(detail.allocations.reduce((sum,a)=>sum+a.amount_cents-a.returned_cents,0),paid);
      assert.equal(detail.items[0].paid_cents,paid);
    }
  }

  const {id:original}=await supplier('supplier-settlements/create',claim);
  await checkSettlement(original,'待审核',0,1900,0,0);
  const originalPath='supplier-settlements/'+original;
  const first=(await ops(originalPath)).batch;
  await ops(originalPath+'/action',{action:'reject',version:first.version,note:'请补充收款信息'});
  await checkSettlement(original,'已驳回',0,0,0,0,true);
  const reapply={...claim,requestId:randomUUID(),note:'已补充收款信息'};
  const {id}=await supplier('supplier-settlements/create',reapply);
  assert.notEqual(id,original);
  assert.equal((await supplier('supplier-settlements/create',reapply)).id,id);
  await supplier('supplier-settlements/create',{...reapply,requestId:randomUUID()},409);
  await checkSettlement(original,'已驳回',0,0,0,0);
  await checkSettlement(id,'待审核',0,1900,0,0);
  const batchPath='supplier-settlements/'+id;
  const pending=(await ops(batchPath)).batch;
  await finance(batchPath+'/action',{action:'pay',version:pending.version},409);
  await ops(batchPath+'/action',{action:'approve',version:pending.version});
  await checkSettlement(id,'待付款',0,1900,0,0);

  async function pay(amount,replacesPaymentId=null) {
    const {batch}=await finance(batchPath);
    const attachment=await finance(batchPath+'/proof',proof('payout-'+amount));
    const payout={action:'pay',requestId:randomUUID(),version:batch.version,amount,reference:(replacesPaymentId?'FLOW-REPAY-':'FLOW-PAY-')+amount,replacesPaymentId,proofs:[attachment]};
    await ops(batchPath+'/action',payout,403);
    await finance(batchPath+'/action',payout);
    await finance(batchPath+'/action',payout);
    const payment=(await supplier(batchPath)).payments.find(p=>p.reference===payout.reference);
    assert.equal(payment.amount_cents,amount*100);
    assert.equal(payment.proofs[0].key,attachment.key);
    return payment.id;
  }
  async function reportReceipt(action,paymentId,note,receivedAmount) {
    const {batch,payments}=await supplier(batchPath);
    const payment=payments.find(p=>p.id===paymentId);
    const body={action,paymentId,paymentVersion:payment.version,version:batch.version,note,receivedAmount};
    await supplier(batchPath+'/action',body);
    return body;
  }

  async function review(paymentId,outcome,extra={}){
    const {batch,payments}=await finance(batchPath);
    const payment=payments.find(p=>p.id===paymentId);
    const proofPath=batchPath+'/proof?payment='+encodeURIComponent(paymentId);
    await ops(proofPath,proof('forbidden'),403);
    const attachment=await finance(proofPath,proof('银行核查-'+outcome));
    assert.equal(attachment.name,'银行核查-'+outcome+'.pdf');
    const body={action:'review_receipt',version:batch.version,paymentId,paymentVersion:payment.version,outcome,
      note:outcome==='trace'?'银行确认汇出，已补充回单':'银行退回已入平台账户',proofs:[attachment],...extra};
    await supplier(batchPath+'/action',body,403);
    await finance(batchPath+'/action',{...body,proofs:[]},422);
    await finance(batchPath+'/action',body);
    await finance(batchPath+'/action',body,409);
    return attachment.key;
  }

  const firstPayment=await pay(7);
  await checkSettlement(id,'部分付款',700,1200,0,0);
  const issueNote='首笔 7 美元只收到 2 美元';
  const issueBody=await reportReceipt('issue',firstPayment,issueNote,2);
  await supplier(batchPath+'/action',issueBody,409);
  await checkSettlement(id,'部分付款',700,1200,200,500);
  const secondPayment=await pay(12);
  await checkSettlement(id,'待确认到账',1900,0,200,500);
  const traceProof=await review(firstPayment,'trace');
  await checkSettlement(id,'待确认到账',1900,0,200,500);
  await reportReceipt('confirm',firstPayment,'收到首笔余款 5 美元');
  await checkSettlement(id,'待确认到账',1900,0,700,0);

  const received=supplierType==='external'?0:4,returned=12-received;
  await reportReceipt('issue',secondPayment,'请核查第二笔银行退回',received);
  await checkSettlement(id,'待确认到账',1900,0,700+received*100,returned*100);
  const returnProof=await review(secondPayment,'return',{returnAmount:returned,returnReference:'BANK-RETURN-02'});
  await checkSettlement(id,'部分付款',700+received*100,returned*100,700+received*100,0);
  const before=await finance(batchPath);
  const oldPay=before.payments.find(p=>p.id===secondPayment);
  assert.deepEqual([oldPay.amount_cents,oldPay.returned_cents,oldPay.repay_due_cents],[1200,returned*100,returned*100]);
  await supplier(batchPath+'/action',{action:'confirm',version:before.batch.version,paymentId:secondPayment,paymentVersion:oldPay.version},409);
  const newProof=await finance(batchPath+'/proof',proof('ordinary'));
  await finance(batchPath+'/action',{action:'pay',version:before.batch.version,amount:returned,requestId:randomUUID(),
    reference:'UNLINKED',proofs:[newProof]},409);
  const replacement=await pay(returned,secondPayment);
  await checkSettlement(id,'待确认到账',1900,0,700+received*100,0);
  const closed=await reportReceipt('confirm',replacement,'重付流水已到账');
  await supplier(batchPath+'/action',closed,409);
  await checkSettlement(id,'已结清',1900,0,1900,0);
  await supplier('supplier-settlements/create',{...claim,requestId:randomUUID()},409);
  for(const actor of [ops,finance,supplier]){
    const old=await actor(originalPath),final=await actor(batchPath);
    assert.equal(old.batch.review_note,'请补充收款信息');
    assert.equal(old.items[0].active,0);
    assert.equal(final.batch.note,reapply.note);
    assert.equal(final.payments.length,3);
    const originalPayment=final.payments.find(p=>p.id===secondPayment);
    assert.equal(originalPayment.reference,'FLOW-PAY-12');
    assert.equal(originalPayment.proofs.length,1);
    assert.equal(originalPayment.repay_due_cents,0);
    assert.equal(final.payments.find(p=>p.id===replacement).replaces_payment_id,secondPayment);
    assert.deepEqual(final.reviewProofs.map(f=>f.proof_key).sort(),[traceProof,returnProof].sort());
    const reviews=final.events.filter(e=>e.action==='review_receipt').map(e=>JSON.parse(e.detail));
    assert.deepEqual(reviews.map(r=>r.outcome),['trace','return']);
    assert.equal(reviews[1].returnReference,'BANK-RETURN-02');
    assert.equal(final.events.filter(e=>e.action==='pay').length,3);
    assert(final.events.some(e=>e.action==='issue'&&JSON.parse(e.detail).note===issueNote));
  }
  assert.equal((await buyer('state')).state.skus.find(s => s.sku === sku).availableQty, 0);

  // Earlier order clients omit the routing field. A supplier-bound order still needs a real, gated task.
  async function freshOrder(ref) {
    const result = await buyer('orders/actions/create', {requestId:randomUUID(), order:{...submission.order, referenceNo:ref}});
    return result.orderNos[0];
  }
  const priorClient = await freshOrder('FLOW-02');
  await ops('orders/' + priorClient + '/actions/review_order', {approved:true, operation:2, logistics:3});
  const arranged = (await ops('supplier-tasks')).tasks.find(t => t.order_no === priorClient);
  assert.equal(arranged.status, '待放行');
  assert.equal(arranged.supplier_id, supplierId);
  const account = (await admin('suppliers')).accounts.find(a => a.id === supplierId);
  await admin('suppliers/' + supplierId + '/account', {version:account.version, status:'停用'});
  const inactive = await freshOrder('FLOW-03');
  const afterPause = (await buyer('state')).state.orders.find(o => o.orderNo === inactive);
  assert.notEqual(afterPause.fulfillmentSource, 'external', 'A disabled supplier cannot be the default route');
}

Promise.all(['external','self_operated'].map(async type=>{
  for(const externalInventory of [false,true])await runLocalSite((origin,password)=>trade(origin,password,type,externalInventory));
})).then(() => console.log('PASS five authenticated roles: quote, purchase, releases, shipping, reconciliation and split settlement')).catch(e => {console.error(e); process.exitCode=1;});
