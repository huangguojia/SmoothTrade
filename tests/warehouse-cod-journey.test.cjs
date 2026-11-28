const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {signIn,proof,runLocalSite,createWarehouse} = require('./helpers/local-site.cjs');

async function verifyArchivedRefunds(root,finance,buyer,source,target) {
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const read=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const save=state=>db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(state));
  const head=(state,no)=>state.orders.find(o=>o.orderNo===no);
  const confirm=(no,status)=>finance('orders/'+no+'/actions/finance_cancel_reconcile',{},status);
  const reports=async()=>new Map((await finance('finance/records')).records.map(r=>[r.orderNo,r.cancellation]));
  const statement=async()=>(await buyer('state')).state.distributorStatement;
  const posted=()=>db.prepare("SELECT id,order_no,detail FROM order_events WHERE action='cancel_refund' AND order_no IN (?,?) ORDER BY id").all(source,target);
  try {
    const originalEvents=posted(), archive=read();
    for (const no of [source,target]) delete head(archive,no).cancellationFunding;
    save(archive);
    const initial=await reports();
    assert.deepEqual(initial.get(source).appliedTo,[{orderNo:target,amount:20}]);
    assert.deepEqual([initial.get(source).cash,initial.get(target).cash],[40,5]);
    assert.deepEqual([initial.get(source).status,initial.get(target).status],['待对账','待对账']);
    const entries=(await statement()).filter(r=>[source,target].includes(r.orderNo));
    assert.equal(entries.length,6);
    assert(entries.every(r=>!r.issues.length));
    assert.deepEqual(entries.filter(r=>r.kind==='原收款').map(r=>[r.orderNo,r.reference,r.amount]),
      [[target,'IN-CANCEL-MIXED',5],[source,'IN-CANCEL-COD',40]]);
    assert.deepEqual(entries.filter(r=>r.kind==='跨单抵扣').map(r=>[r.sourceOrderNo,r.orderNo,r.amount,r.state]),
      [[source,target,20,'已转入现金退款']]);
    assert.deepEqual(entries.filter(r=>r.kind==='取消退款').map(r=>[r.reference,r.amount,r.voucher]),
      [['CN-3',25,'CN-3.pdf'],['CN-1',7,'CN-1.pdf'],['CN-2',13,'CN-2.pdf']]);
    const replay=await buyer('orders/actions/create',{requestId:head(archive,target).creationRequestId});
    assert.deepEqual(replay.state.distributorStatement.filter(r=>[source,target].includes(r.orderNo)),entries);

    const duplicate=structuredClone(archive), second=head(duplicate,target);
    second.cancellationRefunds[0].reference=' cn-1 ';
    save(duplicate);
    const conflicts=await reports();
    const disputed=await statement();
    for (const no of [source,target]) {
      assert(disputed.some(r=>r.orderNo===no && r.state==='待核对' && r.issues.includes('退款流水重复')));
      assert(conflicts.get(no).issues.includes('退款流水重复'));await confirm(no,409);
    }
    const missing=structuredClone(archive);
    const {distributor,sku,date}=head(archive,target);
    missing.orders.push({orderNo:'UNMAPPED-S',distributor,sku,date,qty:1,cod:true,balanceAppliedOut:20},
      {orderNo:'UNMAPPED-T',distributor,sku,date,qty:1,refundBalanceUsed:20});
    save(missing);
    const unlinked=(await statement()).filter(r=>[r.orderNo,r.sourceOrderNo].some(no=>no.startsWith('UNMAPPED-')));
    assert.deepEqual(unlinked.map(r=>[r.sourceOrderNo,r.orderNo,r.amount,r.state]),
      [['','UNMAPPED-T',20,'待核对'],['UNMAPPED-S','',20,'待核对']]);
    const mismatched=structuredClone(archive);
    head(mismatched,source).cancellationRefunds[0].amount=8;
    head(mismatched,source).cancellationRefunds[1].amount=12;
    save(mismatched);
    assert((await reports()).get(source).issues.includes('退款流水与登记记录不符'));
    await confirm(source,409);
    const wrongCash=structuredClone(archive);
    head(wrongCash,target).paidAmount=25;
    save(wrongCash);
    assert((await reports()).get(target).issues.includes('原收款与取消记录不符'));await confirm(target,409);
    const wrongReceipt=structuredClone(archive);
    head(wrongReceipt,target).paymentReference='DIFFERENT-RECEIPT';
    save(wrongReceipt);
    assert((await reports()).get(target).issues.includes('原收款与取消记录不符'));await confirm(target,409);

    const overclaimed=structuredClone(archive), extra=structuredClone(head(archive,target));
    extra.orderNo+='-EXTRA';extra.paymentReference='EXTRA-IN';extra.cancellationRefundReference='EXTRA-OUT';
    extra.cancellationRefunds[0].reference='EXTRA-OUT';
    extra.cancellationFunding={cash:5,appliedOut:0,priorRefund:0,refund:25,restored:0,creditRefund:20,
      allocations:[],convertedSources:[{orderNo:source,shortfall:false,amount:20}]};
    overclaimed.orders.push(extra);save(overclaimed);
    const over=await reports();
    for (const no of [source,target,extra.orderNo]) {
      assert(over.get(no).issues.includes('跨单抵扣金额不符'));await confirm(no,409);
    }

    save(archive);
    const after=await confirm(source);
    assert.equal(head(after.state,target).cancellationFunding.convertedSources[0].orderNo,source);
    assert.equal(head(read(),target).cancellationFunding,undefined);
    await Promise.all([confirm(target),confirm(target)]);await confirm(source);
    const confirmations=db.prepare("SELECT order_no,detail FROM order_events WHERE action='finance_cancel_reconcile' AND order_no IN (?,?) ORDER BY id").all(source,target);
    assert.deepEqual(confirmations.map(e=>e.order_no),[source,target]);
    const [one,two]=confirmations.map(e=>JSON.parse(e.detail));
    assert.deepEqual(one.appliedTo,[{orderNo:target,amount:20}]);
    assert.deepEqual(two.convertedSources,[{orderNo:source,shortfall:false,amount:20}]);
    assert.deepEqual([one,two].map(d=>d.receipts.map(p=>[p.method,p.reference,p.amount])),
      [[['PayPal','IN-CANCEL-COD',40]],[['Bank Transfer','IN-CANCEL-MIXED',5]]]);
    for (const d of [one,two]) assert(d.receipts[0].proofs[0].key);
    assert.deepEqual([...one.transfers,...two.transfers].map(t=>[t.reference,t.amount,t.voucher]),
      [['CN-1',7,'CN-1.pdf'],['CN-2',13,'CN-2.pdf'],['CN-3',25,'CN-3.pdf']]);
    assert.deepEqual(posted(),originalEvents);
    const final=await reports();
    assert.deepEqual([final.get(source).status,final.get(target).status],['已对账','已对账']);
    assert((await statement()).filter(r=>r.kind==='取消退款' && [source,target].includes(r.orderNo)).every(r=>r.state==='已对账'));
    assert.deepEqual(posted(),originalEvents);
  } finally {db.close();}
}

async function run(origin,password,root) {
  const [admin,ops,buyer,finance] = await Promise.all(['admin','operations','distributor','finance'].map(u=>signIn(origin,u,password)));
  const {state} = await admin('state'), customer=state.customers[0];
  const categories=['仓库','直发'], sku='WH', other='DIRECT', date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const address={recipientName:'Test Buyer',address1:'3 Test St',city:'Test Town',state:'CA',postalCode:'90001',country:'US'};
  await admin('state/changes',{changes:[
    {field:'categories',before:state.categories,after:categories},
    {field:'assignedCategories',before:state.assignedCategories,after:categories},
    {field:'collectionMethodConfig',before:state.collectionMethodConfig,after:{PayPal:{rate:5,fixed:1}}},
    {field:'customers',key:customer.id,before:[customer],after:[{...customer,visibleCategories:categories}]},
  ],auditLogs:[]});
  const expected=Object.fromEntries(['allowCod','codLimit','codOutstandingLimit','codShortfallCreditLimit','riskLevel','codEffectiveDate','codApprovalReason'].map(k=>[k,customer[k]??null]));
  await admin('customers/'+customer.id+'/cod-settings',{expected,reason:'验收担保与取消',settings:{...expected,allowCod:true,codLimit:1000,codOutstandingLimit:2000,codShortfallCreditLimit:1000,riskLevel:'正常',codEffectiveDate:date,allowedCollectionMethods:['PayPal']}});
  await admin('suppliers',{name:'Test Supplier',username:'sup.warehouse',password,categories:['直发']});
  const warehouse=await createWarehouse(origin,admin,password,['仓库']);
  await ops('skus/import',{rows:[sku,other].map((code,i)=>({sku:code,name:code,category:categories[i],currency:'USD',channel1:4,customerPrice:10,expected:null}))});
  async function restock(poNo,qty) {
    return warehouse('state/changes',{changes:[{field:'purchases',key:poNo,before:[],after:[{poNo,sku,qty,receivedQty:qty,damagedQty:0,price:4,status:'已入库',currency:'USD',date}]}],auditLogs:[]});
  }
  async function create(ref,code,qty,collection=0,receipt=0,useBalance=false) {
    const requestId=randomUUID(), order={...address,date,referenceNo:ref,items:[{sku:code,qty}],cod:collection>0};
    if(collection)Object.assign(order,{collectionMethod:'PayPal',collectionAmount:collection});
    const body={requestId,order};
    if(receipt){
      const file=await buyer('order-draft-proof',proof(ref,requestId));
      body.payment={amount:receipt,method:collection?'PayPal':'Bank Transfer',reference:'IN-'+ref,proof:file,proofs:[file],useBalance};
    }
    return (await buyer('orders/actions/create',body)).orderNos[0];
  }
  const action=(no,name)=>'orders/'+no+'/actions/'+name;
  const line=(data,no)=>data.state.orders.find(o=>o.orderNo===no);
  const read=async no=>line(await buyer('state'),no);
  const available=async()=>(await buyer('state')).state.skus.find(s=>s.sku===sku).availableQty;
  const review=(no,extra={})=>ops(action(no,'review_order'),{approved:true,source:'warehouse',operation:2,logistics:3,...extra});
  const askCancel=no=>buyer(action(no,'request_cancel'),{reason:'Test cancellation'});
  const approveCancel=no=>ops(action(no,'decide_cancel'),{approved:true,note:'Test approval'});
  const payment=(amount,reference)=>({amount,reference,method:'Bank Transfer',voucher:reference+'.pdf',note:'Test transfer'});
  const shipment={source:'warehouse',carrier:'UPS',trackingNo:'MOCK-TRACK-WH'};
  await admin('suppliers/sku-binding',{sku,version:0,supplierId:(await warehouse('session')).user.supplierId});
  await restock('OPEN',1);
  await admin('suppliers/sku-binding',{sku,version:1,supplierId:''});
  const a=await create('REJECT-AND-RESTOCK',other,3,60,60);
  const original=(await read(a)).paymentProofKey;
  await ops(action(a,'review_order'),{approved:false,operation:0,logistics:0,note:''},422);
  await ops(action(a,'review_order'),{approved:false,operation:0,logistics:0,note:'请换成本仓商品'});
  assert.equal((await read(a)).reviewNote,'请换成本仓商品');
  const corrected=line(await buyer(action(a,'update_rejected'),{...address,items:[{sku,qty:3}],cod:true,collectionMethod:'PayPal',collectionAmount:60}),a);
  assert.deepEqual([corrected.fulfillmentMode,corrected.paymentStatus,corrected.paymentProofKey],['supplier','审核中',original]);
  await review(a,{confirmPayment:true,paid:60});
  assert.equal((await read(a)).fulfillmentStatus,'待采购');
  await ops(action(a,'shipment'),shipment,409);
  assert.equal(await available(),1);
  await askCancel(a);
  await restock('ONE-MORE',1);
  await ops(action(a,'shipment'),shipment,409);
  await ops(action(a,'decide_cancel'),{approved:false,note:'可补货，继续履约'});
  const stocked=await restock('THREE-MORE',3);
  assert.equal(line(stocked,a).fulfillmentStatus,'已锁库');
  assert.equal(await available(),2);
  await ops(action(a,'refund'),payment(21,'OUT-EARLY'),409);
  await ops(action(a,'shipment'),shipment);
  assert.equal(await available(),2);
  await ops(action(a,'delivery'),{});
  await ops(action(a,'shipment'),shipment,409);
  assert.equal((await read(a)).fulfillmentStatus,'已签收');
  await buyer(action(a,'request_cancel'),{reason:'Late'},409);
  assert.equal((await read(a)).refundAmount,21);
  await ops(action(a,'refund'),{...payment(0,'OUT-COD'),amount:''},422);
  await ops(action(a,'refund'),payment(20.999,'OUT-COD'),422);
  await ops(action(a,'refund'),{...payment(20.99,'OUT-COD'),note:''},422);
  await ops(action(a,'refund'),payment(20.99,'OUT-COD'));
  assert.equal((await read(a)).settlementStatus,'返款异常');
  await buyer(action(a,'confirm_refund'),{},409);
  await ops(action(a,'refund'),payment(21,'OUT-COD'));
  await finance(action(a,'finance_refund'),{});
  await buyer(action(a,'report_refund_issue'),{reason:' '},422);
  await buyer(action(a,'report_refund_issue'),{reason:'到账待核实'});
  assert.equal((await read(a)).financeRefundReviewed,false);
  await ops(action(a,'refund'),payment(21,'OUT-COD'));
  await buyer(action(a,'confirm_refund'),{});
  await finance(action(a,'finance_refund'),{});
  assert.deepEqual([(await read(a)).refundConfirmedAmount,(await read(a)).financeRefundReviewed],[21,true]);

  // Real cash and a cross-order balance fund the next purchase. Cancel both sides and check the cash trail.
  const b=await create('CANCEL-COD',sku,1,40,40);
  await review(b,{confirmPayment:true,paid:40});
  assert.equal((await read(b)).refundAmount,22);
  const c=await create('CANCEL-MIXED',sku,2,0,5,true);
  await review(c,{confirmPayment:true,paid:5});
  assert.equal((await read(c)).refundBalanceUsed,20);
  assert.deepEqual((await read(c)).refundBalanceSources,[{orderNo:b,amount:20}]);
  const start=await available();
  await askCancel(b);
  assert.equal(await available(),start);
  await approveCancel(b);
  assert.equal((await read(b)).cancellationRefundAmount,20);
  assert.equal((await read(c)).fulfillmentStatus,'已锁库');
  assert.equal(await available(),0);
  const pay1=payment(7,'CN-1'),pay2=payment(13,'CN-2');
  await Promise.all([ops(action(b,'cancel_refund'),pay1),ops(action(b,'cancel_refund'),pay1)]);
  await ops(action(b,'cancel_refund'),{...pay1,amount:8},409);
  assert.equal((await read(b)).cancellationStatus,'待退款');
  await ops(action(b,'cancel_refund'),payment(14,'CN-OVER'),422);
  await ops(action(b,'cancel_refund'),pay2);
  await ops(action(b,'cancel_refund'),pay2);
  const closed=await read(b);
  assert.deepEqual([closed.cancellationStatus,closed.cancellationRefundedAmount,closed.cancellationRefunds.map(p=>p.amount)],['已退款',20,[7,13]]);
  await askCancel(c); await approveCancel(c);
  const mixed=await read(c);
  assert.deepEqual([mixed.cancellationCreditRefund,mixed.cancellationRefundAmount,mixed.refundBalanceUsed],[20,25,0]);
  await ops(action(c,'cancel_refund'),payment(25,'CN-1'),409);
  await ops(action(c,'cancel_refund'),payment(25,'CN-3'));
  assert.equal(await available(),2);
  await verifyArchivedRefunds(root,finance,buyer,b,c);

  // An open source is restored to its original order. A guarantee is collateral and has no cash receipt.
  const source=await create('OPEN-SOURCE',sku,1,50,50);
  await review(source,{confirmPayment:true,paid:50});
  const guarantee=await create('GUARANTEE',sku,1,55);
  await review(guarantee);
  await ops(action(guarantee,'guarantee_shipping'),{mode:'balance',note:'Guaranty for shipping'});
  assert.equal((await read(source)).balanceAppliedOut,15);
  await askCancel(guarantee); await approveCancel(guarantee);
  const released=await read(guarantee);
  assert.deepEqual([released.cancellationRefundAmount,released.cancellationRestoredBalance,released.guaranteeStatus],[0,15,'已释放']);
  assert.equal((await read(source)).balanceAppliedOut,0);
  const credit=await create('GUARANTEE-CREDIT',sku,1,48);
  await review(credit);
  await ops(action(credit,'guarantee_shipping'),{mode:'credit',note:'信用额度验收'});
  await askCancel(credit); await approveCancel(credit);
  assert.deepEqual([(await read(credit)).cancellationRefundAmount,(await read(credit)).creditDebt],[0,0]);
  const held=await create('COLLATERAL-SOURCE-CLOSED',sku,1,55);
  await review(held);
  await ops(action(held,'guarantee_shipping'),{mode:'balance',note:'余额担保后核实到账'});
  await askCancel(source); await approveCancel(source);
  assert.equal((await read(source)).cancellationRefundAmount,35);
  await ops(action(source,'cancel_refund'),payment(35,'CN-4'));
  const receipt=await buyer('orders/'+held+'/payment-proof',proof('COD-VERIFIED'));
  await buyer(action(held,'submit_payment'),{amount:55,method:'PayPal',reference:'IN-HELD',proof:receipt});
  await ops(action(held,'payment_review'),{approved:true,paid:55});
  assert.deepEqual([(await read(held)).guaranteeRefundCredit,(await read(held)).refundAmount],[15,51.25]);
  await askCancel(held); await approveCancel(held);
  await ops(action(held,'cancel_refund'),payment(70,'CN-5'));
  const zero=await create('ZERO-NET',sku,1,16.84,16.84);
  await ops(action(zero,'review_order'),{approved:true,source:'warehouse',operation:2,logistics:3,confirmPayment:true,paid:16.83},422);
  await review(zero,{confirmPayment:true,paid:16.84});
  assert.deepEqual([(await read(zero)).refundAmount,(await read(zero)).settlementStatus],[0,'无需返款']);
  await askCancel(zero); await approveCancel(zero);
  await ops(action(zero,'cancel_refund'),payment(16.84,'CN-6'));
  const cents=await create('FEE-ROUNDING',sku,1,16.90,16.90);
  await review(cents,{confirmPayment:true,paid:16.90});
  assert.deepEqual([(await read(cents)).collectionFee,(await read(cents)).refundAmount],[1.85,0.05]);
  await askCancel(cents); await approveCancel(cents);
  await ops(action(cents,'cancel_refund'),payment(16.90,'CN-7'));
  const underpaid=await create('PART-RECEIVED',sku,1,0,8);
  await review(underpaid,{confirmPayment:true,paid:8});
  assert.equal((await read(underpaid)).paymentStatus,'付款异常');
  await askCancel(underpaid); await approveCancel(underpaid);
  assert.equal((await read(underpaid)).cancellationRefundAmount,8);
  await ops(action(underpaid,'cancel_refund'),payment(8,'CN-8'));
  const report=await finance('finance/records');
  assert.equal(report.totals.count,1);
  assert.equal(report.records.find(r=>r.orderNo===a).codCollected,60);
  for(const no of [b,c,guarantee,credit,source,held,zero,cents,underpaid])assert.equal(report.records.find(r=>r.orderNo===no).eligible,false);
}

runLocalSite(run).then(()=>console.log('PASS warehouse shortage, rejection, restock, COD receipt, refunds and canceled collateral')).catch(e=>{console.error(e);process.exitCode=1;});
