const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {settlementTab}=require('./supplier-settlement-round.cjs');
const {settlementBankActions}=require('./supplier-merged-bank-return.cjs');
const {check,dollar}=require('./workspace-helpers.cjs');

async function withOffsetBankCase(origin,password,sourceOrder,order,run){
 const root='supplier-settlements',original='UAT-R5-NET-8',bank='UAT-R6-RETURN-3',replacement='UAT-R6-REPAY-3';
 const names=['sup.r1.self','operations','finance','sup.r1.ext'];
 const [own,ops,finance,ext]=await Promise.all(names.map(n=>signIn(origin,n,password)));
 const batches=(await own(root)).batches;
 const id=batches.find(b=>b.orderNos.includes(order)&&b.status==='待确认到账').id;
 const source=batches.find(b=>b.orderNos.includes(sourceOrder)).id;
 const first=batches.find(b=>b.orderNos.includes(order)&&b.status==='已驳回').id;
 const extId=(await ext(root)).batches.find(b=>b.orderNos.includes(sourceOrder)).id;
 const detail=(api,id)=>api(root+'/'+id);
 const [start,old,rejected,other]=await Promise.all([detail(own,id),detail(own,source),detail(own,first),detail(ext,extId)]);
 const initial=start.payments.find(p=>p.reference===original),[item]=start.items;
 assert.equal(initial.reference,original);
 assert.deepEqual(start.reviewHistory.map(e=>e.action),['approve','reject','approve']);
 assert.deepEqual(old.returnOffsets.map(o=>[o.target_batch_id,!!o.released_at,o.amount_cents]),[[first,true,800],[id,false,800]]);
 const actionPath=root+'/'+id+'/action';
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
 try{
  const errors=[];
  async function login(name){
   const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
   page.on('dialog',d=>d.accept());page.on('pageerror',e=>errors.push(e.message));
   assert((await page.request.post(origin+'/api/login',{data:{username:name,password}})).ok());
   await page.goto(origin);return page;
  }
  const [sp,op,fp]=await Promise.all(names.slice(0,3).map(login));
  const parties=[['供应商',sp,own],['运营',op,ops],['财务',fp,finance]];
  const ui=settlementBankActions(fp,sp,id);
  async function postAndRetry(page,api,act,code){
   const [res]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/'+actionPath),act()]);
   const body=res.request().postDataJSON();
   await api(actionPath,body,code);
   if(body.action==='pay')await api(actionPath,{...body,requestId:randomUUID()},409);
   console.log('重提已办理请求',body.action,'HTTP',code);
  }
  await run({root,id,source,first,extId,original,bank,replacement,own,finance,ext,detail,start,old,rejected,other,initial,item,sp,fp,parties,ui,postAndRetry});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
}

async function acceptOffsetBankReturn(origin,password,sourceOrder,order,{stopAfterRepayment=false}={}){
 return withOffsetBankCase(origin,password,sourceOrder,order,async ({
  root,id,source,first,extId,original,bank,replacement,own,finance,ext,detail,start,old,rejected,other,initial,item,sp,fp,parties,ui,postAndRetry
 })=>{
  async function stage(label,status,paid,left,arrived,returned,repaid,issue){
   for(const [role,page,api] of parties){
    const [d,from]=await Promise.all([detail(api,id),detail(api,source)]);
    const b=d.batch,credit=from.stockReturns[0];
    check(label+' '+role+' 状态/原额/抵扣/净实付/剩余/到账/待核查（美分）',
     [b.status,b.total_cents,b.offset_cents,b.paid_cents,b.remaining_cents,b.confirmed_cents,b.issue_cents],
     [status,1600,800,paid,left,arrived,issue]);
    assert.deepEqual([credit.usedCents,credit.availableCents],[800,0]);
    assert.deepEqual(from.returnOffsets,old.returnOffsets);assert.deepEqual(from.payments,old.payments);
    assert.deepEqual(d.reviewHistory,start.reviewHistory);
    assert.deepEqual(d.items.map(i=>[i.order_no,i.offset_cents,i.paid_cents,i.remaining_cents,i.returned_cents,i.repaid_cents]),
     [[order,800,paid,left,returned,repaid]]);
    const p=d.payments.find(p=>p.id===initial.id);
    assert.deepEqual([p.amount_cents,p.returned_cents,p.effective_cents,p.arrived_cents,p.repay_due_cents],
     [800,returned,800-returned,Math.min(arrived,500),returned-repaid]);
    assert.equal(d.payments.length,repaid?2:1);
    assert.deepEqual(d.allocations.filter(a=>a.payment_id===p.id).map(a=>[a.task_id,a.amount_cents,a.returned_cents]),[[item.task_id,800,returned]]);
    assert.equal(d.bankReturns.length,returned?1:0);
    if(returned){
     const [r]=d.bankReturns;assert.deepEqual([r.reference,r.payment_id,r.amount_cents,r.basis],[bank,p.id,300,'recorded']);
     assert.deepEqual(r.allocations.map(a=>[a.task_id,a.amount_cents]),[[item.task_id,300]]);
    }
    if(repaid){
     const r=d.payments.find(p=>p.reference===replacement);
     assert.deepEqual([r.replaces_payment_id,r.amount_cents,r.arrived_cents],[p.id,300,arrived-500]);
     assert.deepEqual(d.allocations.filter(a=>a.payment_id===r.id).map(a=>[a.task_id,a.amount_cents]),[[item.task_id,300]]);
    }
    const view=await ui.batch(page,role);
    assert.deepEqual(await view.locator('.settlement-detail-totals strong').allInnerTexts(),[1600,800,paid,left,arrived].map(n=>dollar(n/100)));
    await page.locator('#close-drawer').click();
   }
   assert.deepEqual(await detail(ext,extId),other);
  }
  await stage('期初', '待确认到账',800,0,0,0,0,0);
  await postAndRetry(sp,own,()=>ui.reportPartial(original,5,'银行到账 5 美元，余款 3 美元待核查'),409);
  await stage('供应商申报实收 5','待确认到账',800,0,500,0,0,300);
  await postAndRetry(fp,finance,()=>ui.recordReturn(original,bank,3),409);
  await stage('银行退回 3','部分付款',500,300,500,300,0,0);
  await postAndRetry(fp,finance,()=>ui.repay(original,replacement,3),200);
  await stage('财务按原流水重付 3','待确认到账',800,0,500,300,300,0);
  if(stopAfterRepayment){
   console.log('首次重付已付未确认检查点',order,id,replacement);
   return;
  }
  await postAndRetry(sp,own,()=>ui.confirm(replacement),409);
  await stage('确认重付到账','已结清',800,0,800,300,300,0);
  for(const [role,page,api] of parties){
   assert.deepEqual(await detail(api,first),rejected);
   const table=await settlementTab(page,role,'payments'),query=page.locator('#settlement-query');
   await query.fill(order);
   assert.deepEqual((await table.locator('td.settlement-id small').allInnerTexts()).sort(),[original,replacement].sort());
   for(const [queryRef,expected] of [[original,original],[replacement,replacement],[bank,original]]){
    await query.fill(queryRef);
    const rows=table.locator('tr').filter({has:page.locator('[data-focus-payment]')});
    check(role+' 按流水号 '+queryRef+' 找到原付款或重付',await rows.locator('td.settlement-id small').allInnerTexts(),[expected]);
   }
   await table.locator('[data-focus-payment]').click();
   const orig=ui.card(page,original),repay=ui.card(page,replacement);
   const returnRow=orig.locator('[data-bank-return="'+bank+'"]');
   await returnRow.waitFor();
   assert(await returnRow.evaluate(el=>el===document.activeElement),'退回号应定位到原付款的这笔银行退回');
   assert((await returnRow.innerText()).includes(order));assert((await returnRow.innerText()).includes('$3.00'));
   await ui.checkProof(orig,'核查凭证',bank);
   await orig.getByRole('button',{name:'重付流水 · '+replacement+' · $3.00'}).click();
   await ui.focused(page,repay);await ui.checkProof(repay,'付款凭证 1',replacement);
   await repay.getByRole('button',{name:'原付款流水 · '+original+' · $8.00'}).click();
   await ui.focused(page,orig);assert((await orig.innerText()).includes('净付款 $5.00 · 已确认到账 $5.00'));
   await ui.checkProof(orig,'付款凭证 1',original,'%PDF-1.4\nUAT R5');
   await page.locator('#close-drawer').click();
  }
  const outside=await ext(root);assert(!JSON.stringify(outside).includes(bank));await ext(root+'/'+id,undefined,404);
  check('外部原付款/到账/抵扣（美分）',[other.batch.paid_cents,other.batch.confirmed_cents,other.batch.offset_cents],[700,700,0]);
  console.log('PASS 第六轮',sourceOrder,source,order,id,original,bank,replacement);
 });
}
module.exports={acceptOffsetBankReturn,withOffsetBankCase};
