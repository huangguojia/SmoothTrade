const assert = require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {runLocalSite} = require('./helpers/local-site.cjs');
const {setupCodSite} = require('./helpers/cod-site.cjs');

async function journey(origin,password,root) {
  const {ops,buyer,finance,stock,endpoint,action,read,report,reconcile,create,submit,ship,available}=await setupCodSite(origin,password);
  const request=(no,status)=>buyer(endpoint(no,'request_cancel'),{reason:'客户取消采购'},status);
  const decide=(no,status)=>action(no,'decide_cancel',{approved:true,note:'核实原单资金'},status);
  const refund=(no,amount,reference,status)=>action(no,'cancel_refund',{amount,method:'Bank Transfer',reference,voucher:reference+'.pdf',note:'模拟退款'},status);
  const finalReview=(no,status)=>finance(endpoint(no,'finance_cancel_reconcile'),{},status);
  const guarantee=(no,status)=>action(no,'guarantee_shipping',{mode:'credit',note:'模拟授信审批'},status);
  const cashReview=(no,amount,extra={})=>action(no,'payment_review',{approved:true,paid:amount,...extra});

  await stock('OPEN',15);
  const source=await create('SOURCE',30), full=await create('FULL',10), topup=await create('TOPUP',8);
  await submit(topup,2.40,'IN-SUPPLEMENT',true);await cashReview(topup,2.40);
  assert.deepEqual([(await read(source)).balanceAppliedOut,(await read(source)).settlementStatus],[12.5,'无需返款']);
  await reconcile(topup);
  const held=await create('HELD',10,false), debt=await create('DEBT',10,false), next=await create('NEXT',10,false);
  await guarantee(held);await guarantee(debt);
  await submit(debt,10,'DEBT-CASH');await cashReview(debt,10,{mode:'credit',note:'登记差额'});
  assert.equal((await read(debt)).creditDebt,6.5);
  await guarantee(next,422);
  await request(held);await guarantee(next,422);await decide(held);
  const cancelledHold=await read(held);
  assert.deepEqual([cancelledHold.cancellationRefundAmount,cancelledHold.cancellationFunding.guaranteeCreditReleased,
    cancelledHold.cancellationFunding.debtVoided,cancelledHold.guaranteeCreditUsed],[0,15,0,0]);
  await refund(held,1,'NEVER-PAID',409);await finalReview(held);await guarantee(next);
  await request(debt);await decide(debt);
  const released=await read(debt);
  assert.deepEqual([released.cancellationRefundAmount,released.cancellationFunding.guaranteeCreditReleased,
    released.cancellationFunding.debtVoided,released.creditDebt],[10,0,6.5,0]);
  await refund(debt,10,'DEBT-OUT');await finalReview(debt);
  await ship(next);await request(next,409);

  await request(full);await reconcile(full,409);await ship(full,409);
  assert.equal((await report(full)).eligible,true);
  await action(full,'decide_cancel',{approved:false,note:'先核对客户申请'});
  assert.equal((await read(source)).balanceAppliedOut,12.5);
  await reconcile(full);await request(full);
  const stockBefore=await available();
  const rollback=new DatabaseSync(path.join(root,'db','profitflow.db'));
  try {
    rollback.exec("CREATE TRIGGER fail_cancel BEFORE INSERT ON order_events WHEN NEW.action='decide_cancel' BEGIN SELECT RAISE(ABORT,'test cancellation rollback'); END");
    await decide(full,500);
    assert.deepEqual([(await read(full)).cancellationStatus,(await read(source)).balanceAppliedOut,await available()],['待运营审核',12.5,stockBefore]);
    rollback.exec('DROP TRIGGER fail_cancel');
  } finally {rollback.close();}
  await decide(full);await decide(full,409);
  const cancelled=await read(full);
  assert.deepEqual([cancelled.cancellationRefundAmount,cancelled.cancellationFunding.cash,cancelled.cancellationRestoredBalance],[10,10,6.5]);
  assert.deepEqual(cancelled.cancellationFunding.allocations,[{orderNo:source,shortfall:true,amount:6.5}]);
  assert.deepEqual([(await read(source)).refundAmount,(await read(source)).settlementStatus,await available()],[6.5,'待返款',stockBefore+1]);
  assert.equal((await report(full)).eligible,false);await reconcile(full,409);await finalReview(full,409);
  await action(full,'finance_cancel_reconcile',{},403);
  await refund(full,10,'OFFSET-OUT');await Promise.all([finalReview(full),finalReview(full)]);
  assert.equal((await read(full)).financeReconciled,true);
  assert.equal((await report(full)).cancellation.status,'已对账');

  await request(topup);await action(topup,'decide_cancel',{approved:true,note:'退款核实；重新核对库存：备注内保留原文'});
  const plan=(await read(topup)).cancellationFunding;
  assert.deepEqual([plan.cash,plan.supplement,plan.restored,plan.refund],[10.4,2.4,6,10.4]);
  assert.equal((await read(source)).refundAmount,12.5);
  await refund(topup,4,'PART-OUT');await refund(topup,4,'PART-OUT');await finalReview(topup,409);
  const partial=(await report(topup)).cancellation;
  assert.deepEqual([partial.paid,partial.remaining,partial.status],[4,6.4,'待退款']);
  await refund(topup,0.005,'SUBCENT',422);await refund(topup,6.41,'EXCESS',422);await refund(topup,6.4,'OFFSET-OUT',409);
  await refund(topup,6.4,'FINAL-OUT');await finalReview(topup);
  assert.equal((await report(topup)).cancellation.transfers.length,2);

  const spare=await create('SECOND-SOURCE',20), onlyBalance=await create('BALANCE-ONLY',0,false);
  assert.equal((await read(onlyBalance)).refundBalanceUsed,15);
  // The order approval actually allocated these two balances. Reconcile just the second booking before cancellation.
  const statement=async()=>(await buyer('state')).state.distributorStatement;
  const leg=(rows,no)=>rows.find(r=>r.kind==='跨单抵扣' && r.orderNo===onlyBalance && r.sourceOrderNo===no);
  const original=await statement(), selected=leg(original,spare);
  const review=async(action,fields)=>{
    const id=randomUUID();
    await finance('finance/statement-review',{action,orderNo:onlyBalance,version:(await buyer('state')).version,
      requestId:id,evidence:'SPLIT-PAYMENT-RECEIPT',reason:'核对第二笔抵扣',...fields});
    return id;
  };
  const reversed=await review('reverse',{key:'offset',sourceOrderNo:spare,allocationKey:selected.allocationKey,amount:2.5});
  const reopened=await statement();
  assert.equal(leg(reopened,spare),undefined);
  assert.deepEqual(leg(reopened,source),leg(original,source));
  assert.equal((await read(spare)).refundAmount,0.5);
  const replacement=await review('source',{key:'offset',sourceOrderNo:spare,amount:2.5,gapId:reversed});
  await review('confirm',{reviewId:replacement});
  assert.equal(leg(await statement(),spare).state,'已对账');
  await request(onlyBalance);await decide(onlyBalance);
  const allBalance=(await read(onlyBalance)).cancellationFunding;
  assert.deepEqual([allBalance.cash,allBalance.refund,allBalance.restored],[0,0,15]);
  assert.deepEqual(allBalance.allocations.map(a=>[a.orderNo,a.amount]),[[source,12.5],[spare,2.5]]);
  await finalReview(onlyBalance);
  assert.deepEqual([(await read(source)).refundAmount,(await read(spare)).refundAmount],[12.5,3]);
  await request(spare);await decide(spare);await refund(spare,20,'SPARE-OUT');await finalReview(spare);

  // If the source is cancelled first, its cash refund has already excluded this specific allocation.
  const last=await create('CLOSED-SOURCE-TARGET',10);
  await request(source);await decide(source);await refund(source,23.5,'SOURCE-OUT');await finalReview(source);
  await request(last);await decide(last);
  const converted=(await read(last)).cancellationFunding;
  assert.deepEqual([converted.restored,converted.creditRefund,converted.refund],[0,6.5,16.5]);
  assert.deepEqual(converted.convertedSources,[{orderNo:source,shortfall:true,amount:6.5}]);
  await refund(last,16.5,'CLOSED-OUT');await finalReview(last);

  // An uploaded supplement is not cash until reviewed. A rejection only leaves the original collection to refund.
  const pending=await create('PENDING-SUPPLEMENT',8);
  await submit(pending,8.4,'UNVERIFIED',true);await request(pending);await decide(pending,409);
  await action(pending,'payment_review',{approved:false,note:'未到账'});await decide(pending);
  assert.equal((await read(pending)).cancellationRefundAmount,8);
  await refund(pending,8,'ORIGINAL-ONLY');await finalReview(pending);

  // A closed source financed the collateral. Both its consumed and unused parts belong to the buyer.
  const collateralSource=await create('COLLATERAL-SOURCE',40), collateral=await create('COLLATERAL',10,false);
  await action(collateral,'guarantee_shipping',{mode:'balance',note:'使用待返款担保'});
  await request(collateralSource);await decide(collateralSource);
  await refund(collateralSource,25,'COLLATERAL-SOURCE-OUT');await finalReview(collateralSource);
  await submit(collateral,10,'COLLATERAL-IN');await cashReview(collateral,10);
  const releasedBalance=await read(collateral);
  assert.deepEqual([releasedBalance.codShortfallCollateralUsed,releasedBalance.guaranteeRefundCredit],[6.5,8.5]);
  await request(collateral);await decide(collateral);
  const collateralPlan=(await read(collateral)).cancellationFunding;
  assert.deepEqual([collateralPlan.cash,collateralPlan.creditRefund,collateralPlan.refund],[10,15,25]);
  assert.deepEqual(collateralPlan.convertedSources,[{orderNo:collateralSource,shortfall:false,amount:15}]);
  await refund(collateral,25,'COLLATERAL-OUT');await finalReview(collateral);

  const historySource=await create('HISTORY-SOURCE',30), historical=await create('NO-MAPPING',10);
  await request(historical);
  const db=new DatabaseSync(path.join(root,'db','profitflow.db'));
  try {
    const load=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const save=state=>db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(state));
    const state=load();
    state.orders.find(o=>o.orderNo===historical).codShortfallBalanceSources=[];
    save(state);
    await decide(historical,409);
    assert.equal((await read(historical)).cancellationStatus,'待运营审核');
    assert.equal((await read(historySource)).balanceAppliedOut,6.5);
    const events=no=>db.prepare('SELECT event_type,amount_cents FROM order_guarantee_events WHERE order_no=? ORDER BY id').all(no).map(Object.values);
    assert.deepEqual(events(held),[['lock',1500],['release',1500]]);
    assert.deepEqual(events(debt),[['lock',1500],['release',1500]]);
    const audit=db.prepare("SELECT count(*) AS n FROM order_events WHERE order_no=? AND action='finance_cancel_reconcile'").get(full);
    assert.equal(audit.n,1);
    const persisted=db.prepare('SELECT eligible,receivable_cents,profit_cents FROM financial_order_records WHERE order_no=?').get(topup);
    assert.deepEqual(Object.values(persisted),[0,0,0]);

    // Older cancellations kept their funding evidence in the audit event, before header snapshots existed.
    const legacy=load();
    for (const o of legacy.orders.filter(o=>[topup,last,onlyBalance,held].includes(o.orderNo))) {
      delete o.cancellationFunding;
      delete o.financeCancellationReconciled;
    }
    save(legacy);
    const event=db.prepare("SELECT id,detail FROM order_events WHERE order_no=? AND action='decide_cancel'").get(topup);
    db.prepare('UPDATE order_events SET detail=? WHERE id=?').run(event.detail+'；重新核对库存：另一张订单',event.id);
    const recovered=await read(topup);
    assert.deepEqual([recovered.cancellationFunding.cash,recovered.cancellationFunding.supplement,recovered.cancellationFunding.allocations],
      [10.4,2.4,[{orderNo:source,shortfall:true,amount:6}]]);
    assert.equal((await read(held)).cancellationFunding.guaranteeCreditReleased,15);
    assert.deepEqual((await read(last)).cancellationFunding.convertedSources,converted.convertedSources);
    assert.equal((await report(topup)).cancellation.status,'待对账');await finalReview(topup);
    assert.deepEqual((await report(topup)).cancellation.transfers.map(t=>t.amount),[4,6.4]);

    // Old audit evidence with a missing source must stay open for verification.
    const broken=db.prepare("SELECT id,detail FROM order_events WHERE order_no=? AND action='decide_cancel'").get(onlyBalance);
    const detail=JSON.parse(broken.detail);
    detail.sources[0].orderNo='UNKNOWN-SOURCE';
    db.prepare('UPDATE order_events SET detail=? WHERE id=?').run(JSON.stringify(detail),broken.id);
    assert.equal((await report(onlyBalance)).cancellation.status,'待核对');await finalReview(onlyBalance,409);

    const restricted=load();
    restricted.skus.push({...restricted.skus[0],sku:'OTHER-SKU',category:'Other category'});
    restricted.orders.find(o=>o.orderNo===held).sku='OTHER-SKU';
    save(restricted);
    assert(!(await ops('finance/records')).records.some(r=>r.orderNo===held));
    assert.equal((await report(held)).orderNo,held);
  } finally {db.close();}
}
runLocalSite(journey).then(()=>console.log('PASS cancellation cash, exact source reversals, credit releases, refund evidence and finance reconciliation')).catch(e=>{console.error(e);process.exitCode=1;});
