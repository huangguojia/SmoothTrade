const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const path = require('node:path');
const {proof,runLocalSite} = require('./helpers/local-site.cjs');
const {setupCodSite} = require('./helpers/cod-site.cjs');

async function journey(origin,password,root) {
  const {ops,warehouse,buyer,sku,date,stock,endpoint,action,read,reconcile,ship,available,create,submit,amounts}=await setupCodSite(origin,password);
  await stock('OPEN',5);
  const source=await create('SOURCE',30), full=await create('FULL',10), partial=await create('PARTIAL',8);
  assert.equal((await read(full)).codShortfallCovered,6.50);
  assert.equal((await read(partial)).paymentDue,2.40);
  assert.deepEqual([(await read(source)).refundAmount,(await read(source)).settlementStatus],[0,'无需返款']);
  await amounts(full,16.50,0);await amounts(partial,14,2.40);
  await ship(partial,409);await reconcile(partial,409);
  await submit(partial,2.39,'WRONG',true,422);
  await submit(partial,2.40,'TOPUP',true);
  await action(partial,'payment_review',{approved:true,paid:2.39},422);
  await action(partial,'payment_review',{approved:false,note:'请重传凭证'});
  assert.equal((await read(partial)).paymentStatus,'待补差额');
  await submit(partial,2.40,'TOPUP-FINAL',true);
  await action(partial,'payment_review',{approved:true,paid:2.40});
  await amounts(partial,16.40,0);await ship(partial);await action(partial,'delivery');await reconcile(partial);
  await ship(full);await action(full,'delivery');await reconcile(full);

  const g=await create('GUARANTEED',10,false);
  await action(g,'guarantee_shipping',{mode:'credit',note:'先发货后核实'});
  await ship(g);await amounts(g,0,16.50);await reconcile(g,409);
  const issuedCost=async no=>(await warehouse('state')).state.orders.find(x=>x.orderNo===no && x.taskId)?.costCents/100;
  const freeAfterShipping=await available(), originalCost=await issuedCost(g);
  assert.equal(originalCost,4);
  // An incoming positive balance must remain available while there is only a shipping guarantee.
  const small=await create('SMALL-SOURCE',20);
  assert.equal((await read(small)).refundAmount,3);
  assert.equal((await read(g)).creditDebt,15);
  await submit(g,10,'topup-final',false,409);
  const receipt=await buyer('orders/'+g+'/payment-proof',proof('G-COLLECT'));
  await buyer(endpoint(g,'submit_payment'),{amount:10,method:'PayPal',proof:receipt});
  await action(g,'delivery');
  await action(g,'payment_review',{approved:true,paid:10,mode:'credit',note:'授信仅用于剩余缺口'});
  const released=await read(g,ops);
  assert.deepEqual([released.guaranteeStatus,released.guaranteeCreditUsed,released.creditDebt,released.codShortfallCovered],['已释放',0,3.5,3]);
  assert.deepEqual([released.fulfillmentStatus,released.trackingNo,await issuedCost(g)],['已签收','TEST-'+g,originalCost]);
  assert.notEqual(released.orderStatus,'已完成');
  assert(released.settlementRecordId);
  assert.equal(await available(),freeAfterShipping);
  await amounts(g,13,3.5);await reconcile(g,409);
  const later=await create('LATER-SOURCE',25);
  const final=await read(g);
  assert.deepEqual([final.creditDebt,final.codShortfallCovered,final.fulfillmentStatus,final.orderStatus],[0,6.5,'已签收','已完成']);
  assert.deepEqual(final.codShortfallBalanceSources,[{orderNo:small,amount:3},{orderNo:later,amount:3.5}]);
  assert.equal((await read(later)).refundAmount,4.25);
  await amounts(g,16.50,0);await reconcile(g);
  await action(g,'payment_review',{approved:true,paid:10},409);

  // The parcel can be signed before a supplement is reviewed. Its stock and original cost must not move again.
  await stock('RESTOCK',8);
  const postShip=await create('POST-SHIP-TOPUP',6,false);
  await action(postShip,'guarantee_shipping',{mode:'credit',note:'在途后补款'});
  await ship(postShip);await submit(postShip,6,'POST-COLLECT');
  await action(postShip,'payment_review',{approved:true,paid:6});
  const pending=await read(postShip,ops);
  assert.deepEqual([pending.guaranteeStatus,pending.fulfillmentStatus,pending.paymentDue,pending.codShortfallCovered],['已释放','已发货',6.05,4.25]);
  await action(postShip,'delivery');await amounts(postShip,10.25,6.05);
  const stillFree=await available();
  await submit(postShip,6.05,'POST-COLLECT',true,409);
  await submit(postShip,6.05,'POST-SUPPLEMENT',true);
  await action(postShip,'payment_review',{approved:true,paid:6.05});
  const signed=await read(postShip,ops);
  assert.deepEqual([signed.fulfillmentStatus,signed.orderStatus,signed.creditDebt,signed.codShortfallPaid,signed.unitCostSnapshot],['已签收','已完成',0,6.05,pending.unitCostSnapshot]);
  assert.equal(await available(),stillFree);
  await amounts(postShip,16.30,0);await reconcile(postShip);

  const cashSource=await create('GUARANTEE-SOURCE',40), cashHold=await create('BALANCE-GUARANTEE',10,false);
  await action(cashHold,'guarantee_shipping',{mode:'balance',note:'可用余额担保'});
  assert.equal((await read(cashSource)).balanceAppliedOut,15);
  await amounts(cashHold,0,16.50);await reconcile(cashHold,409);
  await ship(cashHold);await submit(cashHold,10,'CASH-HOLD');
  await action(cashHold,'payment_review',{approved:true,paid:10});
  const cleared=await read(cashHold);
  assert.deepEqual([cleared.guaranteeStatus,cleared.guaranteeBalanceUsed,cleared.refundBalanceUsed],['已释放',0,6.5]);
  assert.equal((await read(cashSource)).balanceAppliedOut,6.5);
  await amounts(cashHold,16.50,0);await reconcile(cashHold);

  const legacy=await create('LEGACY-HOLD',6,false,[{sku,qty:2}]);
  await action(legacy,'guarantee_shipping',{mode:'credit',note:'旧版担保单'});
  await ship(legacy);await action(legacy,'delivery');await submit(legacy,6,'LEGACY-COLLECT');
  const db=new DatabaseSync(path.join(root,'db','profitflow.db'));
  try {
    const events=no=>db.prepare('SELECT event_type,amount_cents FROM order_guarantee_events WHERE order_no=? ORDER BY id').all(no).map(e=>[e.event_type,e.amount_cents]);
    assert.deepEqual(events(g),[['lock',1500],['release',1500]]);
    const entry=JSON.parse(db.prepare("SELECT detail FROM order_events WHERE order_no=? AND action='finance_reconcile'").get(g).detail);
    assert.deepEqual([entry.reference,entry.cash,entry.offsets,entry.remaining],[released.settlementRecordId,10,6.5,0]);

    // Old releases could leave the original credit hold and a premature reconciliation on an already verified receipt.
    const previous=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const old=previous.orders.find(o=>o.orderNo===legacy);
    Object.assign(old,{paymentStatus:'已付款',paymentReview:'approved_credit',codShortfallMode:'credit',codShortfall:20.30,
      creditDebt:20.30,reviewedAt:date,reviewedBy:'operations',settlementStatus:'无需返款',refundStatus:'无需返款',financeReconciled:true});
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(previous));
    db.exec("CREATE TRIGGER fail_release BEFORE INSERT ON order_guarantee_events WHEN NEW.event_type='release' BEGIN SELECT RAISE(ABORT,'test rollback'); END");
    await ops('state',undefined,500);
    assert.equal((await read(legacy)).guaranteeStatus,'已担保');
    assert.deepEqual(events(legacy),[['lock',2500]]);
    db.exec('DROP TRIGGER fail_release');
    await ops('state');await ops('state');
    const restored=await read(legacy);
    assert.deepEqual([restored.fulfillmentStatus,restored.guaranteeStatus,restored.guaranteeCreditUsed,restored.creditDebt],['已签收','已释放',0,4.80]);
    assert.deepEqual([restored.financeReconciled,restored.trackingNo,restored.codShortfallCovered],[false,'TEST-'+legacy,15.5]);
    assert.deepEqual(events(legacy),[['lock',2500],['release',2500]]);
    await amounts(legacy,21.5,4.80);await reconcile(legacy,409);
  } finally {db.close();}

  const second='COD-SECOND';
  await ops('skus/import',{rows:[{sku:second,name:second,category:'COD',currency:'USD',channel1:7,customerPrice:10,originPrices:{国内发货:{currency:'USD',unitPrice:7,version:0}},expected:null}]});
  const multi=await create('MULTI-HOLD',10,false,[{sku,qty:1},{sku:second,qty:1}]);
  await action(multi,'guarantee_shipping',{mode:'credit',note:'两件商品分别核成本'});
  assert.equal((await read(multi)).fulfillmentStatus,'待发货');
  await stock('SECOND-RESTOCK',1,second,7);
  await ops('state');await ship(multi);
  const costs=async()=>(await warehouse('state')).state.orders.filter(o=>o.orderNo===multi && o.taskId).map(o=>[o.sku,o.costCents/100]);
  assert.deepEqual(await costs(),[[sku,4],[second,7]]);
  await submit(multi,10,'MULTI-COLLECT');await action(multi,'payment_review',{approved:true,paid:10});
  assert.deepEqual(await costs(),[[sku,4],[second,7]]);
}
runLocalSite(journey).then(()=>console.log('PASS COD offsets, top-up verification, guaranteed shipping, releases, later receipts and reconciliation')).catch(e=>{console.error(e);process.exitCode=1;});
