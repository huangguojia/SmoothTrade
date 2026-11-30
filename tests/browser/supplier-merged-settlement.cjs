const assert=require('node:assert/strict');
const {write,readRow,check,dollar}=require('./workspace-helpers.cjs');
const {settlementTab,acknowledgeBill,openBatch}=require('./supplier-settlement-round.cjs');
const {acceptMergedBankReturn}=require('./supplier-merged-bank-return.cjs');

async function acceptMergedSettlement({ops,finance,s1,s2},orders,receiptScenario='normal'){
  const supplier={page:s2,name:'外部货盘',amount:21};
  const parties=[[ops,'运营'],[finance,'财务'],[s2,'供应商']];
  const reason='请在结算说明中补齐两单收款信息';
  const memo=orders.join('、')+' 合并申请，收款户名：外部货盘';
  const payments=[
    {ref:'UAT-MERGE-P1',amount:12,parts:[12,0]},
    {ref:'UAT-MERGE-P2',amount:18,parts:[9,9]},
    {ref:'UAT-MERGE-P3',amount:12,parts:[0,12]}
  ];
  let oldId,id;
  async function submit(note){
    const drawer=s2.locator('#action-drawer.show');
    await drawer.locator('#settlement-create-note').waitFor();
    check('供应商合并预览',await drawer.locator('.supplier-unified-total strong').innerText(),'$42.00');
    check('预览明细行数',await drawer.locator('.detail-row').count(),2);
    for(const no of orders)assert.equal(await drawer.locator('.detail-row').filter({hasText:no}).locator('strong').innerText(),'$21.00');
    await drawer.locator('#settlement-create-note').fill(note);
    const result=await write(s2,drawer.locator('[data-settlement-create]'),'/supplier-settlements/create');
    assert(result.id);return result.id;
  }
  async function available(page,role,expected){
    const table=await settlementTab(page,role,'available');
    for(const no of orders){
      await page.locator('#settlement-query').fill(no);
      assert.equal(await table.locator('tbody tr').filter({hasText:no}).count(),expected);
      if(expected)check(role+' 可申请 '+no,(await readRow(table,no))['应结金额'],'$21.00');
    }
  }
  async function snapshot(target,status,paid,remaining,arrived,perOrder,issue=0,checkDetail){
    for(const [p,role] of parties){
      const table=await settlementTab(p,role,'batches');
      const row=await readRow(table,target);
      const amounts=[42,paid,remaining,arrived].map(dollar);
      const statusText=issue?status+' 到账异常 '+dollar(issue):status;
      check(role+' '+status+' 列表',[row['状态'].replace(/\s+/g,' ').trim(),row['总金额'],row['已付 / 剩余 / 到账'].replace(/\s+/g,' ').trim()],
        [statusText,amounts[0],dollar(paid)+' 剩余 '+dollar(remaining)+' 已确认到账 '+dollar(arrived)]);
      const d=await openBatch(p,table,target);
      check(role+' '+status+' 应结/已付/剩余/到账',await d.locator('.settlement-detail-totals strong').allInnerTexts(),amounts);
      for(const [i,no] of orders.entries()){
        const item=d.locator('section.drawer-section').filter({has:p.getByRole('heading',{name:new RegExp(no)})});
        const due=status==='已驳回'?0:21-perOrder[i];
        assert((await item.innerText()).includes('应结 $21.00 · 已分摊付款 '+dollar(perOrder[i])));
        assert((await item.locator('[data-order-balance]').innerText()).startsWith('剩余应付 '+dollar(due)+' ·'));
      }
      if(status==='已驳回'){
        assert((await d.innerText()).includes(reason));
        assert.equal(await d.locator('article.settlement-payment').count(),0);
        assert.equal(await d.locator('[data-settlement-action="pay"]').count(),0);
      }
      if(checkDetail)await checkDetail(p,role,d);
    }
  }
  async function action(page,role,batch,kind,fill,ref){
    const d=await openBatch(page,await settlementTab(page,role,'batches'),batch);
    if(fill)await fill(d);
    const scope=ref?d.locator('article.settlement-payment').filter({hasText:ref}):d;
    await write(page,scope.locator('[data-settlement-action="'+kind+'"]'),'/supplier-settlements/'+batch+'/action');
  }
  async function inspectPayments(posted,confirmed){
    for(const [p,role] of parties){
      const table=await settlementTab(p,role,'payments');
      for(const [index,no] of orders.entries()){
        await p.locator('#settlement-query').fill(no);
        const expected=posted.filter(pay=>pay.parts[index]>0);
        check(role+' 按原单回查 '+no,await table.locator('[data-focus-payment]').count(),expected.length);
        for(const pay of expected){
          const row=await readRow(table,pay.ref);
          const state=confirmed.includes(pay)?'已到账':'待确认';
          check(role+' '+no+' '+pay.ref,[row['付款金额'],row['到账状态']],[dollar(pay.amount),state]);
          const button=table.locator('tbody tr').filter({hasText:pay.ref}).locator('[data-focus-payment]');
          const paymentId=await button.getAttribute('data-focus-payment');
          await button.click();
          const d=p.locator('#action-drawer.show #settlement-detail');
          const entry=d.locator('article').filter({has:p.getByRole('link',{name:'付款凭证 1 · '+pay.ref+'.pdf'})});
          await p.waitForFunction(id=>document.activeElement?.id==='settlement-payment-'+id,paymentId);
          const parts=pay.parts.flatMap((amount,i)=>amount?[orders[i]+' · '+dollar(amount)]:[]);
          check(role+' '+pay.ref+' 实际订单分摊',(await entry.locator('[data-payment-allocations][open] p').allInnerTexts()).sort(),parts.sort());
          assert((await entry.innerText()).includes('已确认到账 '+dollar(confirmed.includes(pay)?pay.amount:0)));
          await p.locator('#close-drawer').click();
        }
      }
    }
  }
  for(const no of orders)await acknowledgeBill(supplier,no);
  for(const [p,role] of parties)await available(p,role,1);
  const choose=await settlementTab(s2,'供应商','available');
  for(const no of orders)await choose.getByRole('checkbox',{name:'选择订单 '+no,exact:true}).check();
  await choose.locator('[data-settlement-preview]').click();
  oldId=await submit('第二单和第三单合并，请审核');console.log('第五轮原结算单',oldId);
  await snapshot(oldId,'待审核',0,42,0,[0,0]);
  await action(ops,'运营',oldId,'reject',d=>d.locator('#settlement-review-note').fill(reason));
  await snapshot(oldId,'已驳回',0,0,0,[0,0]);
  for(const [p,role] of parties)await available(p,role,1);
  const rejected=await openBatch(s2,await settlementTab(s2,'供应商','batches'),oldId);
  await rejected.locator('[data-settlement-reapply]').click();
  id=await submit(memo);assert.notEqual(oldId,id);console.log('第五轮重新提交',id);
  await snapshot(id,'待审核',0,42,0,[0,0]);
  await available(s2,'供应商',0);
  await action(ops,'运营',id,'approve');
  await snapshot(id,'待付款',0,42,0,[0,0]);
  const posted=[],confirmed=[];
  async function pay(p){
    await action(finance,'财务',id,'pay',async d=>{
      await d.locator('#settlement-pay-amount').fill(String(p.amount));
      await d.locator('#settlement-pay-reference').fill(p.ref);
      await d.locator('#settlement-pay-file').setInputFiles({name:p.ref+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n'+p.ref+'\n%%EOF')});
    });
    posted.push(p);
  }
  async function receive(p){
    await action(s2,'供应商',id,'confirm',null,p.ref);
    confirmed.push(p);
  }
  const [p1,p2,p3]=payments;
  async function step(run,status,paid,remaining,received,parts){
    await run();
    await snapshot(id,status,paid,remaining,received,parts);
    await inspectPayments(posted,confirmed);
  }
  await step(()=>pay(p1),'部分付款',12,30,0,[12,0]);
  await step(()=>pay(p2),'部分付款',30,12,0,[21,9]);
  if(receiptScenario!=='normal'){
    await step(()=>pay(p3),'待确认到账',42,0,0,[21,21]);
    await step(()=>receive(p1),'待确认到账',42,0,12,[21,21]);
    await step(()=>receive(p3),'待确认到账',42,0,24,[21,21]);
    await acceptMergedBankReturn({parties,finance,s2,id,orders,payments,snapshot},receiptScenario);
  }else{
    await step(()=>receive(p2),'部分付款',30,12,18,[21,9]);
    await step(()=>pay(p3),'待确认到账',42,0,18,[21,21]);
    await step(()=>receive(p1),'待确认到账',42,0,30,[21,21]);
    await step(()=>receive(p3),'已结清',42,0,42,[21,21]);
  }
  await snapshot(oldId,'已驳回',0,0,0,[0,0]);
  for(const [p,role] of parties){
    await available(p,role,0);
    const content=await settlementTab(p,role,'batches');
    for(const no of orders){
      await p.locator('#settlement-query').fill(no);
      check(role+' '+no+' 保留原申请和新单',await content.locator('[data-settlement-open]').count(),2);
      assert.equal((await readRow(content,oldId))['状态'],'已驳回');
      assert.equal((await readRow(content,id))['状态'],'已结清');
    }
  }
  const other=await settlementTab(s1,'供应商','batches');
  await s1.locator('#settlement-query').fill(id);
  assert.equal(await other.locator('[data-settlement-open]').count(),0);
}
module.exports={acceptMergedSettlement};
