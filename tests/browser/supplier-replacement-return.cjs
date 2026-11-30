const assert=require('node:assert/strict');
const {check,dollar,readRow}=require('./workspace-helpers.cjs');
const {settlementTab,openBatch}=require('./supplier-settlement-round.cjs');

async function acceptReplacementReturn({parties,orders,payments,id,bank,replacement,snapshot,
  card,focused,checkProof,reportPartial,recordReturn,repay,confirm}){
  const [first,original,last]=payments;
  const secondBank='UAT-MERGE-RETURN-10',secondWire='UAT-MERGE-REPAY2-10';
  const note='首次重付12美元只收到2美元，请核查余款10美元';

  async function allocations(entry,gross,refunds){
    const expected=orders.map((no,i)=>no+' · '+dollar(gross[i])+(refunds?
      ' · 银行退回 '+dollar(refunds[i])+' · 净分摊 '+dollar(gross[i]-refunds[i]):''));
    check('逐单付款分摊',(await entry.locator('[data-payment-allocations] p').allTextContents()).sort(),expected.sort());
  }
  async function bankRecord(entry,ref,amounts,due){
    check('本流水退回记录数',await entry.locator('[data-bank-return]').count(),1);
    const rows=entry.locator('[data-bank-return="'+ref+'"] .detail-row');
    const actual=await rows.evaluateAll(items=>items.map(row=>[row.querySelector('span').innerText,row.querySelector('strong').innerText]));
    check(ref+' 倒序冲回',actual,[[orders[1],dollar(amounts[1])],[orders[0],dollar(amounts[0])]]);
    await checkProof(entry,'核查凭证',ref);
    const balances=orders.map((no,i)=>no+' · 已登记重付 '+dollar(amounts[i]-due[i])+' · 可重付余额 '+dollar(due[i]));
    check('该来源的订单余额',(await entry.locator('[data-task-repay]').allTextContents()).sort(),balances.sort());
  }
  async function fromList(p,table,ref,amount,status){
    const row=await readRow(table,ref);
    check(ref+' 金额与状态',[row['付款金额'].replace(/\s+/g,' '),row['到账状态']],[amount,status]);
    await table.locator('tr').filter({hasText:ref}).locator('[data-focus-payment]').click();
    const entry=card(p,ref);
    await focused(p,entry);
    await checkProof(entry,'付款凭证 1',ref);
    return entry;
  }
  async function jump(p,from,label,ref,amount){
    await from.getByRole('button',{name:label+' · '+ref+' · '+dollar(amount),exact:true}).click();
    await focused(p,card(p,ref));
  }
  async function inspect({stage,status,paid,remaining,arrived,orderPaid,wasReturned=false,newWireStatus}){
    console.log('第七轮',stage,id);
    await snapshot(id,status,paid,remaining,arrived,orderPaid,wasReturned?0:10);
    for(const [p,role] of parties){
      const detail=await openBatch(p,await settlementTab(p,role,'batches'),id);
      const totalReturns=wasReturned?[4,18]:[3,9];
      const totalRepaid=newWireStatus?[4,18]:[3,9];
      for(const [i,no] of orders.entries()){
        const item=detail.locator('section.drawer-section').filter({has:p.getByRole('heading',{name:new RegExp(no)})});
        check(role+' '+no+' 剩余应付和累计冲回、重付',await item.locator('[data-order-balance]').innerText(),
          '剩余应付 '+dollar(21-orderPaid[i])+' · 累计退回 '+dollar(totalReturns[i])+' · 累计重付 '+dollar(totalRepaid[i]));
      }
      const table=await settlementTab(p,role,'payments');
      for(const [i,no] of orders.entries()){
        await p.locator('#settlement-query').fill(no);
        const sibling=i===0?first.ref:last.ref;
        const refs=[sibling,original.ref,replacement];
        if(newWireStatus)refs.push(secondWire);
        check(role+' 按原单号查 '+no,(await table.locator('td.settlement-id small').allInnerTexts()).sort(),refs.sort());

        const unaffected=await fromList(p,table,sibling,'$12.00','已到账');
        check('同单其余付款分摊',await unaffected.locator('[data-payment-allocations] p').allTextContents(),[no+' · $12.00']);
        assert.equal(await unaffected.locator('[data-bank-return]').count(),0);
        await p.locator('#close-drawer').click();

        const root=await fromList(p,table,original.ref,'$18.00 净付款 $6.00','部分到账，余款退回');
        await allocations(root,[9,9],[3,9]);
        await bankRecord(root,bank,[3,9],[0,0]);
        assert((await root.innerText()).includes('净付款 $6.00 · 已确认到账 $6.00 · 银行退回 $12.00'));
        await jump(p,root,'重付流水',replacement,12);
        await p.locator('#close-drawer').click();

        const prior=await fromList(p,table,replacement,wasReturned?'$12.00 净付款 $2.00':'$12.00',wasReturned?'部分到账，余款退回':'异常');
        await allocations(prior,[3,9],wasReturned?[1,9]:null);
        assert((await prior.innerText()).includes(note));
        assert((await prior.innerText()).includes('净付款 '+dollar(wasReturned?2:12)+' · 已确认到账 $2.00'));
        if(wasReturned)await bankRecord(prior,secondBank,[1,9],newWireStatus?[0,0]:[1,9]);
        else assert.equal(await prior.locator('[data-bank-return]').count(),0);
        await jump(p,prior,'原付款流水',original.ref,18);
        await p.locator('#close-drawer').click();

        if(newWireStatus){
          const next=await fromList(p,table,secondWire,'$10.00',newWireStatus);
          await allocations(next,[1,9]);
          assert((await next.innerText()).includes('净付款 $10.00 · 已确认到账 '+dollar(newWireStatus==='已到账'?10:0)));
          await jump(p,next,'上笔重付流水',replacement,12);
          await jump(p,prior,'重付流水',secondWire,10);
          await jump(p,next,'原付款流水',original.ref,18);
          await jump(p,root,'后续重付流水',secondWire,10);
          await p.locator('#close-drawer').click();
        }
      }
    }
  }
  await reportPartial(replacement,2,note);
  await inspect({stage:'首次重付实收2',status:'待确认到账',paid:42,remaining:0,arrived:32,orderPaid:[21,21]});
  await recordReturn(replacement,secondBank,10);
  await inspect({stage:'首次重付退回10',status:'部分付款',paid:32,remaining:10,arrived:32,orderPaid:[20,12],wasReturned:true});
  await repay(replacement,secondWire,10);
  await inspect({stage:'二次重付10',status:'待确认到账',paid:42,remaining:0,arrived:32,orderPaid:[21,21],wasReturned:true,newWireStatus:'待确认'});
  await confirm(secondWire);
  await inspect({stage:'二次重付到账',status:'已结清',paid:42,remaining:0,arrived:42,orderPaid:[21,21],wasReturned:true,newWireStatus:'已到账'});
}
module.exports={acceptReplacementReturn};
