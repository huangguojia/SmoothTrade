const assert=require('node:assert/strict');
const {join}=require('node:path');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

async function run(origin,password,root) {
  const [buyer,finance,ops]=await Promise.all(['distributor','finance','operations'].map(u=>signIn(origin,u,password)));
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const raw=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const data=raw(), distributor=data.customers[0].name, base={distributor,sku:'DEMO',qty:1,date:'2026-11-27',
    cancellationStatus:'已退款',fulfillmentStatus:'已取消',paymentReview:'approved',paymentProof:'receipt.pdf',paymentMethod:'Bank'};
  const transfer=(reference,amount,voucher)=>({reference,amount,method:'Bank',voucher});
  const source={...base,orderNo:'SOURCE',cod:true,collectionAmount:40,paymentReference:'IN-40',balanceAppliedOut:20,
    cancellationAppliedOut:20,cancellationRefundAmount:20,cancellationRefundedAmount:20,cancellationRefundReference:'OUT-13',
    cancellationRefunds:[transfer('OUT-7',7,'seven.pdf'),transfer('OUT-13',13,'thirteen.pdf')]};
  const target={...base,orderNo:'TARGET',paidAmount:5,paymentReference:'IN-5',cancellationRefundAmount:25,cancellationRefundedAmount:25,
    cancellationCreditRefund:20,cancellationRefundReference:' out-7 ',cancellationRefunds:[transfer(' out-7 ',25,'twenty-five.pdf')]};
  const foreign={...source,distributor:'Another buyer',orderNo:'FOREIGN',paymentReference:'FOREIGN-IN',cancellationRefunds:[],cancellationRefundReference:''};
  data.orders=[source,target,foreign];
  db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(data));
  const id=db.prepare("INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) VALUES('TARGET','cancel_refund','ops','operations','then','{}','{}',?)")
    .run(JSON.stringify(transfer('OUT-25',25,'twenty-five.pdf'))).lastInsertRowid;
  const journal=()=>db.prepare('SELECT * FROM order_events WHERE id=?').get(id);
  const posted=journal(), original=structuredClone(target.cancellationRefunds);
  const read=()=>buyer('state'), endpoint='finance/statement-review';
  const request=async(action,extra)=>({action,orderNo:'TARGET',requestId:randomUUID(),version:(await read()).version,
    reason:'对照结算明细逐笔核实',evidence:'BANK-ARCHIVE',...extra});
  const map={key:'converted',sourceOrderNo:'SOURCE',amount:20};
  const fix={key:'refund:0',original:' out-7 ',reference:'OUT-25'};
  try {
    let view=await read();
    assert(view.state.distributorStatement.some(r=>r.orderNo==='TARGET' && !r.sourceOrderNo && r.amount===20 && r.state==='待核对'));
    assert(!JSON.stringify(view.state).includes('FOREIGN'));
    const initial=await request('source',map);
    for(const other of [buyer,ops]) await other(endpoint,initial,403);
    await finance(endpoint,{...initial,evidence:''},422);
    await finance(endpoint,{...initial,sourceOrderNo:'FOREIGN'},409);
    await finance(endpoint,{...initial,amount:20.01},409);
    await finance(endpoint,initial);
    await finance(endpoint,initial);
    await finance(endpoint,{...initial,requestId:randomUUID()},409);
    await finance(endpoint,await request('confirm',{reviewId:initial.requestId}),409);
    await finance(endpoint,await request('reference',{...fix,reference:'IN-40'}),409);
    const correction=await request('reference',fix);
    await finance(endpoint,correction);
    await finance('orders/TARGET/actions/finance_cancel_reconcile',{},409);
    view=await read();
    let rows=view.state.distributorStatement;
    const link=rows.find(r=>r.orderNo==='TARGET' && r.sourceOrderNo==='SOURCE');
    assert.deepEqual([link.state,link.amount,link.reviews[0].sourceOrderNo],['待对账',20,'SOURCE']);
    assert.equal(rows.find(r=>r.reference==='OUT-25').state,'待对账');
    assert.deepEqual(raw().orders.find(o=>o.orderNo==='TARGET').cancellationRefunds,original);
    for (const review of [initial,correction]) await finance(endpoint,await request('confirm',{reviewId:review.requestId}));
    const again=await signIn(origin,'distributor',password);
    rows=(await again('state')).state.distributorStatement;
    assert(rows.filter(r=>r.reviews?.length).every(r=>r.state==='已对账'));
    assert.equal(rows.filter(r=>r.kind==='跨单抵扣').length,1);
    assert.deepEqual(rows.filter(r=>r.kind==='取消退款').map(r=>r.amount).sort((a,b)=>a-b),[7,13,25]);
    assert.equal(rows.find(r=>r.reference==='OUT-25').reviews[0].original,' out-7 ');
    assert(rows.find(r=>r.reference==='OUT-7').reviews[0].confirmation.by);
    const reconciled=await finance('orders/TARGET/actions/finance_cancel_reconcile',{});
    assert(reconciled.state.orders.find(o=>o.orderNo==='TARGET').financeCancellationReconciled);
    assert.deepEqual(journal(),posted);
    assert.equal(db.prepare("SELECT count(*) n FROM order_events WHERE action LIKE 'statement_%'").get().n,4);
    assert.deepEqual(raw().orders.find(o=>o.orderNo==='TARGET').cancellationRefunds,original);
    const next=raw(), repeated=transfer('BANK-SINGLE',10,'single.pdf');
    next.orders.push({...base,orderNo:'DOUBLE-IMPORT',paidAmount:10,paymentReference:'IN-SINGLE',cancellationRefundAmount:10,
      cancellationRefundedAmount:10,cancellationRefundReference:'BANK-SINGLE',cancellationRefunds:[repeated,{...repeated}]});
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(next));
    const duplicate=await request('duplicate',{orderNo:'DOUBLE-IMPORT',original:'BANK-SINGLE',key:'refund:1'});
    await finance(endpoint,duplicate);
    await finance(endpoint,await request('confirm',{orderNo:'DOUBLE-IMPORT',reviewId:duplicate.requestId}));
    const single=(await read()).state.distributorStatement.filter(r=>r.orderNo==='DOUBLE-IMPORT');
    assert.equal(single.filter(r=>r.kind==='取消退款').length,1);
    assert.equal(single.find(r=>r.kind==='重复退款登记').state,'已对账');
    assert.equal(raw().orders.find(o=>o.orderNo==='DOUBLE-IMPORT').cancellationRefunds.length,2);
    // The imported copy had been retained in place of the original. Reopen, then exclude the copy.
    const undo=await request('reverse',{orderNo:'DOUBLE-IMPORT',reviewId:duplicate.requestId});
    await finance(endpoint,undo);
    let reopened=(await read()).state.distributorStatement.filter(r=>r.orderNo==='DOUBLE-IMPORT');
    assert.equal(reopened.filter(r=>r.kind==='取消退款').length,2);
    assert(reopened.every(r=>r.state==='待核对'));
    await finance('orders/DOUBLE-IMPORT/actions/finance_cancel_reconcile',{},409);
    const correctDuplicate=await request('duplicate',{orderNo:'DOUBLE-IMPORT',original:'BANK-SINGLE',key:'refund:0'});
    await finance(endpoint,correctDuplicate);
    await finance(endpoint,await request('confirm',{orderNo:'DOUBLE-IMPORT',reviewId:correctDuplicate.requestId}));
    reopened=(await read()).state.distributorStatement.filter(r=>r.orderNo==='DOUBLE-IMPORT');
    assert.equal(reopened.find(r=>r.kind==='取消退款').key,'refund:1');
    assert.equal(reopened.find(r=>r.kind==='重复退款登记').key,'refund:0');
    assert(reopened.filter(r=>r.key.startsWith('refund:')).every(r=>r.state==='已对账'));
    assert.deepEqual(raw().orders.find(o=>o.orderNo==='DOUBLE-IMPORT').cancellationRefunds,[repeated,repeated]);
    const unbalanced=raw();
    unbalanced.orders.push({...base,orderNo:'SHORT',paidAmount:20,paymentReference:'IN-SHORT',cancellationRefundAmount:20,
      cancellationRefundedAmount:20,cancellationRefundReference:'OUT-SHORT',
      cancellationRefunds:[transfer('OUT-SHORT',10,'same.pdf'),transfer('OUT-SHORT',10,'same.pdf')]});
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(unbalanced));
    await finance(endpoint,await request('duplicate',{orderNo:'SHORT',original:'OUT-SHORT',key:'refund:1'}),409);
    assert((await read()).state.distributorStatement.filter(r=>r.orderNo==='SHORT').every(r=>r.state==='待核对'));
  } finally {db.close();}
}
runLocalSite(run).then(()=>console.log('PASS finance statement repair, original evidence, role isolation, replay and dual-ended confirmation'))
  .catch(e=>{console.error(e);process.exitCode=1;});
