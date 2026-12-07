const assert=require('node:assert/strict');
const {check,dollar,readRow,write}=require('./workspace-helpers.cjs');
const {settlementTab,openBatch}=require('./supplier-settlement-round.cjs');
const {acceptReplacementReturn}=require('./supplier-replacement-return.cjs');
const {acceptOverlappingRepayments}=require('./supplier-overlapping-repayments.cjs');

async function acceptMergedBankReturn({parties,finance,s2,id,orders,payments,snapshot},scenario){
  const [first,original,last]=payments;
  const bank='UAT-MERGE-RETURN-12';
  const replacement='UAT-MERGE-REPAY-12';
  const explanation='本笔18美元仅收到6美元，余款请核查';
  const returned=[3,9];
  const {card,batch,checkProof,focused,reportPartial,recordReturn,repay,confirm}=settlementBankActions(finance,s2,id);
  async function ledger({status,paid,remaining,arrived,hasReturn=false,repaid=false,received=false}){
    const perOrder=hasReturn&&!repaid?[18,12]:[21,21];
    await snapshot(id,status,paid,remaining,arrived,perOrder,hasReturn?0:12);
    for(const [p,role] of parties){
      const d=await batch(p,role);
      for(const [i,no] of orders.entries()){
        const item=d.locator('section.drawer-section').filter({has:p.getByRole('heading',{name:new RegExp(no)})});
        check(role+' '+no+' 订单余额',await item.locator('[data-order-balance]').innerText(),
          '剩余应付 '+dollar(21-perOrder[i])+' · 累计退回 '+dollar(hasReturn?returned[i]:0)+' · 累计重付 '+dollar(repaid?returned[i]:0));
      }
      const table=await settlementTab(p,role,'payments');
      for(const [i,no] of orders.entries()){
        await p.locator('#settlement-query').fill(no);
        const refs=[i===0?first.ref:last.ref,original.ref];
        if(repaid)refs.push(replacement);
        check(role+' '+no+' 付款流水',(await table.locator('td.settlement-id small').allInnerTexts()).sort(),refs.sort());
        const sibling=await readRow(table,i===0?first.ref:last.ref);
        check(role+' 另一笔12美元付款',[sibling['付款金额'],sibling['到账状态']],['$12.00','已到账']);
        const row=await readRow(table,original.ref);
        check(role+' '+no+' 原付款',[row['付款金额'].replace(/\s+/g,' '),row['到账状态']],
          [hasReturn?'$18.00 净付款 $6.00':'$18.00',hasReturn?'部分到账，余款退回':'异常']);
        if(repaid){
          const row=await readRow(table,replacement);
          check(role+' '+no+' 重付款',[row['付款金额'],row['到账状态']],['$12.00',received?'已到账':'待确认']);
        }
        await table.locator('tr').filter({hasText:original.ref}).locator('[data-focus-payment]').click();
        const orig=card(p,original.ref);
        await focused(p,orig);
        assert((await orig.innerText()).includes(explanation));
        assert((await orig.innerText()).includes('净付款 '+dollar(hasReturn?6:18)+' · 已确认到账 $6.00'));
        const alloc=orders.map((no,i)=>no+' · $9.00'+(hasReturn?' · 银行退回 '+dollar(returned[i])+' · 净分摊 '+dollar(9-returned[i]):''));
        check(role+' 原付款逐单净额',(await orig.locator('[data-payment-allocations] p').allInnerTexts()).sort(),alloc.sort());
        await checkProof(orig,'付款凭证 1',original.ref);
        if(hasReturn){
          const bankRows=orig.locator('[data-bank-return="'+bank+'"] .detail-row');
          check(role+' 银行退回顺序及分摊',await bankRows.evaluateAll(rows=>rows.map(row=>
            [row.querySelector('span').innerText,row.querySelector('strong').innerText])),
            [[orders[1],'$9.00'],[orders[0],'$3.00']]);
          await checkProof(orig,'核查凭证',bank);
          await orig.locator('[data-repay-balance] summary').click();
          const balances=orders.map((no,i)=>no+' · 已登记重付 '+dollar(repaid?returned[i]:0)+' · 可重付余额 '+dollar(repaid?0:returned[i]));
          check(role+' 原付款可重付金额',(await orig.locator('[data-task-repay]').allInnerTexts()).sort(),balances.sort());
        }
        if(repaid){
          await orig.getByRole('button',{name:'重付流水 · '+replacement+' · $12.00',exact:true}).click();
          const next=card(p,replacement);
          await focused(p,next);
          check(role+' 重付款逐单分摊',(await next.locator('[data-payment-allocations] p').allInnerTexts()).sort(),
            orders.map((no,i)=>no+' · '+dollar(returned[i])).sort());
          await checkProof(next,'付款凭证 1',replacement);
          assert((await next.innerText()).includes('净付款 $12.00 · 已确认到账 '+dollar(received?12:0)));
          await p.locator('#close-drawer').click();
          await table.locator('tr').filter({hasText:replacement}).locator('[data-focus-payment]').click();
          await focused(p,next);
          await next.getByRole('button',{name:'原付款流水 · '+original.ref+' · $18.00',exact:true}).click();
          await focused(p,orig);
        }
        await p.locator('#close-drawer').click();
      }
    }
  }

  await reportPartial(original.ref,6,explanation);
  await ledger({status:'待确认到账',paid:42,remaining:0,arrived:30});

  await recordReturn(original.ref,bank,12);
  await ledger({status:'部分付款',paid:30,remaining:12,arrived:30,hasReturn:true});

  if(scenario==='overlapping-repayments'){
    await acceptOverlappingRepayments({parties,finance,orders,payments,id,bank,snapshot,
      card,checkProof,reportPartial,recordReturn,repay,confirm});
    return;
  }
  await repay(original.ref,replacement,12);
  await ledger({status:'待确认到账',paid:42,remaining:0,arrived:30,hasReturn:true,repaid:true});

  if(scenario==='repeat-bank-return'){
    await acceptReplacementReturn({parties,orders,payments,id,bank,replacement,snapshot,
      card,focused,checkProof,reportPartial,recordReturn,repay,confirm});
    return;
  }
  await confirm(replacement);
  await ledger({status:'已结清',paid:42,remaining:0,arrived:42,hasReturn:true,repaid:true,received:true});
}
function settlementBankActions(finance,s2,id){
  const actionPath='/supplier-settlements/'+id+'/action';
  const drawer=p=>p.locator('#action-drawer.show');
  const card=(p,ref)=>drawer(p).locator('article.settlement-payment').filter({
    has:p.getByRole('link',{name:'付款凭证 1 · '+ref+'.pdf',exact:true})
  });
  async function batch(p,role){return openBatch(p,await settlementTab(p,role,'batches'),id);}
  async function upload(p,ref){
    await drawer(p).locator('#settlement-pay-file').setInputFiles({
      name:ref+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n'+ref+'\n%%EOF')
    });
  }
  async function checkProof(entry,label,ref,expectedText=ref){
    const link=entry.getByRole('link',{name:label+' · '+ref+'.pdf',exact:true});
    const file=await link.evaluate(async a=>{
      const response=await fetch(a.href);
      return {status:response.status,type:response.headers.get('content-type'),body:await response.text()};
    });
    check(label+' '+ref+' 文件',[file.status,file.type,file.body.includes(expectedText)],[200,'application/pdf',true]);
  }
  async function focused(p,entry){
    const target=await entry.getAttribute('id');
    await p.waitForFunction(id=>document.activeElement?.id===id,target);
    await entry.locator('[data-payment-allocations][open]').waitFor();
  }
  async function reportPartial(ref,amount,note){
    await batch(s2,'供应商');
    const entry=card(s2,ref);
    await entry.locator('[data-received-amount]').fill(String(amount));
    await entry.locator('[data-receipt-note]').fill(note);
    await write(s2,entry.locator('[data-settlement-action="issue"]'),actionPath);
  }
  async function recordReturn(ref,returnRef,amount){
    await batch(finance,'财务');
    await card(finance,ref).locator('[data-receipt-review]').click();
    const form=drawer(finance);
    await form.getByText('本次处理流水 · '+ref+' ·',{exact:false}).waitFor();
    await form.locator('#receipt-outcome').selectOption('return');
    const field=form.locator('#bank-return-amount');
    check('财务可退未到账余款',await field.getAttribute('max'),String(amount));
    await form.locator('#bank-return-reference').fill(returnRef);
    await form.locator('#receipt-review-note').fill('银行已将未到账的'+amount+'美元退回');
    await upload(finance,returnRef);
    await field.fill((amount+0.01).toFixed(2));
    await form.locator('[data-settlement-action="review_receipt"]').click();
    await finance.getByText('请核对退回金额及银行退回流水号',{exact:true}).waitFor();
    await field.fill(String(amount));
    await write(finance,form.locator('[data-settlement-action="review_receipt"]'),actionPath);
  }
  async function repay(source,ref,amount,{available=amount,otherSources=[],note=''}={}){
    const due=await batch(finance,'财务');
    assert.equal(await due.locator('[data-settlement-action="pay"]').count(),0);
    check('本批可重付来源数',await due.locator('[data-receipt-repay]').count(),1+otherSources.length);
    for(const other of otherSources)assert.equal(await card(finance,other).locator('[data-receipt-repay]').count(),1);
    await card(finance,source).locator('[data-receipt-repay]').click();
    const form=drawer(finance);
    await form.getByText('本次处理流水 · '+source+' ·',{exact:false}).waitFor();
    const field=form.locator('#settlement-pay-amount');
    check(source+' 可重新支付金额',[await field.inputValue(),await field.getAttribute('max')],[String(available),String(available)]);
    await field.fill(String(amount));
    await form.locator('#settlement-pay-reference').fill(ref);
    if(note)await form.locator('#settlement-pay-note').fill(note);
    await upload(finance,ref);
    await write(finance,form.locator('[data-settlement-action="pay"]'),actionPath);
  }
  async function confirm(ref){
    await batch(s2,'供应商');
    await write(s2,card(s2,ref).locator('[data-settlement-action="confirm"]'),actionPath);
  }

  return {card,batch,checkProof,focused,reportPartial,recordReturn,repay,confirm};
}
module.exports={acceptMergedBankReturn,settlementBankActions};
