const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {withOffsetBankCase}=require('./supplier-return-offset-bank.cjs');
const {settlementTab}=require('./supplier-settlement-round.cjs');
const {check,dollar}=require('./workspace-helpers.cjs');

async function acceptOffsetSecondReturn(origin,password,sourceOrder,order){
 return withOffsetBankCase(origin,password,sourceOrder,order,async ({
  root,id,source,first,extId,original,bank,replacement,own,finance,ext,detail,start,old,rejected,
  other,initial,item,sp,fp,parties,ui,postAndRetry
 })=>{
  const secondBank='UAT-R7-RETURN-1',secondWire='UAT-R7-REPAY-1';
  const memo='补付 '+replacement+' 的银行退回余款，原付款 '+original;
  const prior=start.payments.find(p=>p.reference===replacement);
  assert.equal(prior.replaces_payment_id,initial.id);
  assert.deepEqual([start.payments.length,start.bankReturns.length,initial.amount_cents,initial.returned_cents,initial.effective_cents,initial.arrived_cents,initial.repay_due_cents],
   [2,1,800,300,500,500,0]);
  const actionPath=root+'/'+id+'/action';
  async function inspect(stage,{status,paid,left,arrived,issue,priorReceived,returned,repaid}){
   for(const [role,page,api] of parties){
    const [d,credit]=await Promise.all([detail(api,id),detail(api,source)]);
    const b=d.batch;
    check(stage+' '+role+' 状态/应付原额/抵扣/净实付/待付/实收/待核查（美分）',
     [b.status,b.total_cents,b.offset_cents,b.paid_cents,b.remaining_cents,b.confirmed_cents,b.issue_cents],
     [status,1600,800,paid,left,arrived,issue]);
    assert.deepEqual([credit.stockReturns[0].usedCents,credit.stockReturns[0].availableCents],[800,0]);
    assert.deepEqual(credit.returnOffsets,old.returnOffsets);assert.deepEqual(credit.payments,old.payments);
    assert.deepEqual(d.reviewHistory,start.reviewHistory);
    assert.deepEqual(d.payments.find(p=>p.id===initial.id),initial);
    assert.deepEqual(d.bankReturns.find(r=>r.reference===bank),start.bankReturns[0]);
    const mid=d.payments.find(p=>p.id===prior.id),last=d.payments.find(p=>p.reference===secondWire);
    assert.deepEqual([mid.replaces_payment_id,mid.amount_cents,mid.effective_cents,mid.returned_cents,mid.arrived_cents,mid.repay_due_cents],
     [initial.id,300,300-returned,returned,priorReceived,returned-repaid]);
    assert.equal(d.payments.length,repaid?3:2);
    assert.deepEqual(d.items.map(i=>[i.order_no,i.offset_cents,i.paid_cents,i.remaining_cents,i.returned_cents,i.repaid_cents]),
     [[order,800,paid,left,300+returned,300+repaid]]);
    assert.deepEqual(d.allocations.filter(a=>a.payment_id===initial.id),start.allocations.filter(a=>a.payment_id===initial.id));
    const allocation=p=>d.allocations.filter(a=>a.payment_id===p.id).map(a=>[a.task_id,a.amount_cents,a.returned_cents]);
    assert.deepEqual(allocation(mid),[[item.task_id,300,returned]]);
    assert.equal(d.bankReturns.length,returned?2:1);
    if(returned){
     const r=d.bankReturns.find(r=>r.reference===secondBank);
     assert.deepEqual([r.payment_id,r.amount_cents,r.basis],[prior.id,100,'recorded']);
     assert.deepEqual(r.allocations.map(a=>[a.task_id,a.amount_cents]),[[item.task_id,100]]);
    }
    if(repaid){
     assert.deepEqual([last.replaces_payment_id,last.amount_cents,last.arrived_cents,last.note],[prior.id,100,arrived-700,memo]);
     assert.deepEqual(allocation(last),[[item.task_id,100,0]]);
    }
    const view=await ui.batch(page,role);
    assert.deepEqual(await view.locator('.settlement-detail-totals strong').allInnerTexts(),[1600,800,paid,left,arrived].map(n=>dollar(n/100)));
    await page.locator('#close-drawer').click();
   }
   assert.deepEqual(await detail(ext,extId),other);
  }
  await inspect('首次重付未确认',{status:'待确认到账',paid:800,left:0,arrived:500,issue:0,priorReceived:0,returned:0,repaid:0});
  await postAndRetry(sp,own,()=>ui.reportPartial(replacement,2,'首次重付 3 美元，仅到账 2 美元'),409);
  await inspect('反馈到账 2',{status:'待确认到账',paid:800,left:0,arrived:700,issue:100,priorReceived:200,returned:0,repaid:0});
  await postAndRetry(fp,finance,()=>ui.recordReturn(replacement,secondBank,1),409);
  await inspect('再次退回 1',{status:'部分付款',paid:700,left:100,arrived:700,issue:0,priorReceived:200,returned:100,repaid:0});
  const version=(await detail(finance,id)).batch.version;
  const attempt={action:'pay',version,amount:1,reference:'UAT-R7-WRONG-SOURCE',proofs:prior.proofs,requestId:randomUUID()};
  for(const sourceId of [initial.id,null]){
   await finance(actionPath,{...attempt,replacesPaymentId:sourceId},409);
  }
  await finance(actionPath,{...attempt,amount:1.01,replacesPaymentId:prior.id},422);
  console.log('原付款及普通付款均不能占用首次重付的 $1；超过 $1 的重付被拒绝');
  await postAndRetry(fp,finance,()=>ui.repay(replacement,secondWire,1,{note:memo}),200);
  await inspect('二次重付 1',{status:'待确认到账',paid:800,left:0,arrived:700,issue:0,priorReceived:200,returned:100,repaid:100});
  await postAndRetry(sp,own,()=>ui.confirm(secondWire),409);
  await inspect('二次重付到账',{status:'已结清',paid:800,left:0,arrived:800,issue:0,priorReceived:200,returned:100,repaid:100});

  for(const [role,page,api] of parties){
   assert.deepEqual(await detail(api,first),rejected);
   const table=await settlementTab(page,role,'payments'),query=page.locator('#settlement-query');
   await query.fill(order);
   check(role+' 按目标订单查汇出流水',(await table.locator('td.settlement-id small').allInnerTexts()).sort(),[original,replacement,secondWire].sort());
   for(const [ref,payment,amount] of [[original,original],[bank,original,3],[replacement,replacement],[secondBank,replacement,1],[secondWire,secondWire]]){
    await query.fill(ref);
    check(role+' 按完整流水号 '+ref,await table.locator('td.settlement-id small').allInnerTexts(),[payment]);
    await table.locator('[data-focus-payment]').click();
    const card=ui.card(page,payment);
    if(amount){
     const line=card.locator('[data-bank-return="'+ref+'"]');await line.waitFor();
     assert(await line.evaluate(e=>document.activeElement===e));
     assert.deepEqual(await line.locator('.detail-row span').allTextContents(),[order]);
     assert.deepEqual(await line.locator('.detail-row strong').allTextContents(),[dollar(amount)]);
     await ui.checkProof(card,'核查凭证',ref);
    }else{
     await ui.focused(page,card);
     await ui.checkProof(card,'付款凭证 1',ref,ref===original?'%PDF-1.4\nUAT R5':ref);
    }
    await page.locator('#close-drawer').click();
   }
   await query.fill(secondWire);await table.locator('[data-focus-payment]').click();
   async function jump(from,label,to,amount){
    await ui.card(page,from).getByRole('button',{name:label+' · '+to+' · '+dollar(amount),exact:true}).click();
    await ui.focused(page,ui.card(page,to));
   }
   await jump(secondWire,'上笔重付流水',replacement,3);
   await jump(replacement,'原付款流水',original,8);
   await jump(original,'后续重付流水',secondWire,1);
   await jump(secondWire,'原付款流水',original,8);
   await jump(original,'重付流水',replacement,3);
   await jump(replacement,'重付流水',secondWire,1);
   await page.locator('#close-drawer').click();
  }
  const external=await ext(root);
  for(const ref of [original,bank,replacement,secondBank,secondWire])assert(!JSON.stringify(external).includes(ref));
  await ext(root+'/'+id,undefined,404);
  check('外部原付/到账/抵扣（美分）',[other.batch.paid_cents,other.batch.confirmed_cents,other.batch.offset_cents],[700,700,0]);
  console.log('PASS 第七轮',sourceOrder,source,order,id,original,bank,replacement,secondBank,secondWire);
 });
}
module.exports={acceptOffsetSecondReturn};
