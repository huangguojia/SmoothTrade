const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {check,dollar}=require('./workspace-helpers.cjs');
const {settlementTab,openBatch}=require('./supplier-settlement-round.cjs');

async function acceptReturnReapproval(origin,password,sourceOrder,order,{stopAfterPayment=false}={}){
 const root='supplier-settlements',endpoint=id=>root+'/'+id;
 const logins=['sup.r1.self','operations','finance','sup.r1.ext'];
 const [own,ops,finance,external]=await Promise.all(logins.map(n=>signIn(origin,n,password)));
 const batches=(await own(root)).batches;
 const source=batches.find(b=>b.orderNos.includes(sourceOrder)).id;
 const first=batches.find(b=>b.orderNos.includes(order)&&b.status==='待付款').id;
 const before=await own(endpoint(source)),receipt=before.stockReturns[0].receiptId;
 const extId=(await external(root)).batches.find(b=>b.orderNos.includes(sourceOrder)).id;
 const extBefore=await external(endpoint(extId));
 const reason='请重新核对 CH-A 退货货款后提交',memo='已核对原退货入库单，请重新审核';
 const ref='UAT-R5-NET-8';
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
 try{
  const errors=[];
  async function login(name){
   const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:980}});
   p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());
   assert((await p.request.post(origin+'/api/login',{data:{username:name,password}})).ok());
   await p.goto(origin);return p;
  }
  const [sp,op,fp]=await Promise.all(logins.slice(0,3).map(login));
  const parties=[['自营供应商','供应商',sp,own],['运营','运营',op,ops],['财务','财务',fp,finance]];
  async function drawer(page,role,id,query=order){
   const content=await settlementTab(page,role,'batches');
   await page.locator('#settlement-query').fill(query);
   return openBatch(page,content,id);
  }
  async function clickPost(page,button,path){
   const [res]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/'+path),button.click()]);
   const data=await res.json();assert(res.ok(),JSON.stringify(data));return {data,body:res.request().postDataJSON()};
  }
  async function stage(label,id,status,used,paid,left,received,available,released,active){
   for(const [name,role,page,api] of parties){
    const [from,to]=await Promise.all([api(endpoint(source)),api(endpoint(id))]);
    const c=from.stockReturns[0],b=to.batch;
    check(label+' '+name+' 状态/原额/抵扣/实付/待付/到账/旧单可用（美分）',
     [b.status,b.total_cents,b.offset_cents,b.paid_cents,b.remaining_cents,b.confirmed_cents,c.availableCents],
     [status,1600,used,paid,left,received,available]);
    assert.deepEqual([c.receiptId,c.usedCents],[receipt,800-available]);
    const links=from.returnOffsets.filter(o=>o.receipt_id===receipt);
    assert.deepEqual(links.map(o=>o.target_order_no),Array(links.length).fill(order));
    assert.deepEqual(links.map(o=>o.amount_cents),Array(links.length).fill(800));
    assert.deepEqual([links.filter(o=>o.released_at).length,links.filter(o=>!o.released_at).length],[released,active]);
    assert.deepEqual(to.items.map(i=>[i.order_no,i.offset_cents,i.remaining_cents]),[[order,used,left]]);
    const d=await drawer(page,role,id);
    assert.deepEqual(await d.locator('.settlement-detail-totals strong').allInnerTexts(),
     (used?[1600,used,paid,left,received]:[1600,paid,left,received]).map(n=>dollar(n/100)));
    await page.locator('#close-drawer').click();
   }
  }
  await stage('首次通过未付款',first,'待付款',800,0,800,0,0,0,1);
  const initial=await finance(endpoint(first));
  const stalePay={action:'pay',version:initial.batch.version,amount:8,reference:'UAT-R5-STALE',requestId:randomUUID()};
  let d=await drawer(op,'运营',first);
  await d.locator('#settlement-review-note').fill(reason);
  const reject=await clickPost(op,d.locator('[data-settlement-action=reject]'),endpoint(first)+'/action');
  await ops(endpoint(first)+'/action',reject.body,409);
  await finance(endpoint(first)+'/action',stalePay,409);
  console.log('原结算单重复驳回、旧页付款均返回 409');
  await stage('驳回',first,'已驳回',0,0,0,0,800,1,0);
  assert.deepEqual((await own(root)).available.filter(i=>i.orderNo===order).map(i=>i.amount),[1600]);
  d=await drawer(sp,'供应商',first);
  await d.locator('[data-settlement-reapply]').click();
  await sp.locator('#settlement-create-note').fill(memo);
  const submit=await clickPost(sp,sp.locator('[data-settlement-create]'),root+'/create');
  const next=submit.data.id;assert(next&&next!==first);
  assert.equal((await own(root+'/create',submit.body)).id,next);
  await own(root+'/create',{...submit.body,requestId:randomUUID()},409);
  console.log('重放重提请求返回同号，新请求重复重提返回 409',next);
  await stage('供应商重提',next,'待审核',0,0,1600,0,800,1,0);
  d=await drawer(op,'运营',next);
  await d.locator('#settlement-return-offset').selectOption(receipt);
  const review=await clickPost(op,d.locator('[data-settlement-action=approve]'),endpoint(next)+'/action');
  await ops(endpoint(next)+'/action',review.body,409);
  await ops(endpoint(first)+'/action',reject.body,409);
  console.log('重复重审、从首次结算单再次释放均返回 409');
  await stage('重新审核',next,'待付款',800,0,800,0,0,1,1);
  d=await drawer(fp,'财务',next);
  assert.equal(Number(await d.locator('#settlement-pay-amount').inputValue()),8);
  await finance(endpoint(next)+'/action',{...stalePay,version:(await finance(endpoint(next))).batch.version,amount:16},422);
  await d.locator('#settlement-pay-reference').fill(ref);
  await d.locator('#settlement-pay-file').setInputFiles({name:ref+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nUAT R5\n%%EOF')});
  const pay=await clickPost(fp,d.locator('[data-settlement-action=pay]'),endpoint(next)+'/action');
  await finance(endpoint(next)+'/action',pay.body,200);
  await finance(endpoint(next)+'/action',{...pay.body,requestId:randomUUID()},409);
  console.log('按原额付 16 返回 422，同笔实付 8 重放返回 200，换请求号重复付款返回 409');
  await stage('财务付款',next,'待确认到账',800,800,0,0,0,1,1);
  if(stopAfterPayment){
   assert.deepEqual(errors,[]);
   console.log('重审已付未确认检查点',order,next,ref);
   return;
  }
  d=await drawer(sp,'供应商',next);
  const confirm=await clickPost(sp,d.locator('[data-settlement-action=confirm]'),endpoint(next)+'/action');
  await own(endpoint(next)+'/action',confirm.body,409);
  console.log('重复确认到账返回 409');
  await stage('供应商确认',next,'已结清',800,800,0,800,0,1,1);
  for(const [name,role,page,api] of parties){
   const [from,old,reapplied]=await Promise.all([source,first,next].map(id=>api(endpoint(id))));
   assert.deepEqual(old.payments,[]);assert.deepEqual(old.allocations,[]);
   assert.deepEqual(reapplied.payments.map(p=>[p.reference,p.amount_cents,p.arrived_cents]),[[ref,800,800]]);
   assert.deepEqual(reapplied.allocations.map(a=>[a.task_id,a.amount_cents]),[[reapplied.items[0].task_id,800]]);
   assert.deepEqual(from.payments,before.payments);assert.deepEqual(from.allocations,before.allocations);
   assert.deepEqual(old.events.map(e=>e.action),['提交结算单','approve','reject']);
   assert.deepEqual(reapplied.events.map(e=>e.action),['提交结算单','approve','pay','confirm']);
   const history=[first,first,next];
   assert.deepEqual(old.reviewHistory,reapplied.reviewHistory);
   assert.ok(Array.isArray(reapplied.reviewHistory),'新结算详情缺少同一订单历次审核记录');
   check(name+' 历次审核与本次抵扣/释放（美分）',reapplied.reviewHistory.map(e=>[e.batchId,e.action,e.offsetCents]),
    history.map((id,i)=>[id,['approve','reject','approve'][i],800]));
   assert.equal(reapplied.reviewHistory[1].note,reason);
   for(const id of [first,next]){
    const detail=await drawer(page,role,id);
    const rows=detail.locator('[data-settlement-review-history] [data-review-event]');
    assert.equal(await rows.count(),3);
    for(const [i,row] of (await rows.all()).entries()){
     const label=i===1?'驳回':'审核通过',word=i===1?'释放':'抵扣';
     const txt=await row.innerText();
     for(const s of [history[i],label,word,order,'$8.00','operations'])assert(txt.includes(s),s);
    }
    assert((await rows.nth(1).innerText()).includes(reason));
    const related=id===first?next:first;
    await rows.locator('[data-settlement-open="'+related+'"]').first().click();
    await page.locator('#drawer-title').getByText(related,{exact:true}).waitFor();
    await page.locator('#close-drawer').click();
   }
   const originView=await drawer(page,role,source,sourceOrder);
   const links=originView.locator('[data-return-offset-link]');
   assert((await links.filter({hasText:first}).innerText()).includes('已释放 $8.00'));
   assert((await links.filter({hasText:next}).innerText()).includes('已抵扣 $8.00'));
   await page.locator('#close-drawer').click();
  }
  assert.deepEqual(await external(endpoint(extId)),extBefore);
  await external(endpoint(first),undefined,404);await external(endpoint(next),undefined,404);
  check('外部原付款/到账/抵扣（美分）',[extBefore.batch.paid_cents,extBefore.batch.confirmed_cents,extBefore.batch.offset_cents],[700,700,0]);
  const perf=(await own('suppliers/performance')).profitRows.filter(r=>r.orderNo===sourceOrder&&r.revenueCents&&['refund','adjustment'].includes(r.kind));
  check('原单供货收入调整（美分）',perf.map(r=>r.revenueCents).sort((a,b)=>a-b),[-800,-800,800]);
  assert.deepEqual(errors,[]);
  console.log('PASS 第五轮',sourceOrder,source,'→',order,'首次',first,'重新提交',next,'实付',ref);
 }finally{await browser.close();}
}
module.exports={acceptReturnReapproval};
