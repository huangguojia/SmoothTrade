const assert=require('node:assert/strict');
const {check,dollar}=require('./workspace-helpers.cjs');
const {settlementTab}=require('./supplier-settlement-round.cjs');

async function acceptOverlappingRepayments({parties,finance,orders,payments,id,bank,snapshot,
  card,checkProof,reportPartial,recordReturn,repay,confirm}){
  const [first,root,last]=payments;
  // Expected bank allocations are fixed independently of the application's allocator.
  const a={ref:'UAT8-A7',source:root,parts:[3,4]},b={ref:'UAT8-B5',source:root,parts:[0,5]};
  const a1={ref:'UAT8-A1',source:a,parts:[1,1]},a2={ref:'UAT8-A2',source:a,parts:[0,3]};
  const b1={ref:'UAT8-B1',source:b,parts:[0,1]},b2={ref:'UAT8-B2',source:b,parts:[0,2]};
  const wires=[first,root,last];
  const receipts=new Map([[first,12],[root,6],[last,12]]);
  const returns=new Map([[root,{ref:bank,parts:[3,9]}]]);
  const sum=parts=>parts[0]+parts[1];
  async function pay(wire,available,otherSources=[]){
    await repay(wire.source.ref,wire.ref,sum(wire.parts),{available,otherSources:otherSources.map(w=>w.ref)});
    wires.push(wire);
  }
  async function partial(wire){
    await reportPartial(wire.ref,2,wire.ref+' 实收2美元，余款请核查');
    receipts.set(wire,2);
  }
  async function returned(wire,ref,parts){
    await recordReturn(wire.ref,ref,sum(parts));
    returns.set(wire,{ref,parts});
  }
  async function received(wire){
    await confirm(wire.ref);
    receipts.set(wire,sum(wire.parts));
  }

  async function inspect(stage,paid,arrived,orderPaid,{rootDue=[0,0],aDue=[0,0],bDue=0,issue=0}={}){
    console.log('第八轮',stage,id);
    const status=arrived===42?'已结清':paid===42?'待确认到账':'部分付款';
    const sourceDue=new Map([[root,rootDue],[a,aDue],[b,[0,bDue]]]);
    await snapshot(id,status,paid,42-paid,arrived,orderPaid,issue,async(p,role,detail)=>{
      check(role+' 付款流水数',await detail.locator('article.settlement-payment').count(),wires.length);
      for(const [i,no] of orders.entries()){
        const item=detail.locator('section.drawer-section').filter({has:p.getByRole('heading',{name:new RegExp(no)})});
        const refunded=[...returns.values()].reduce((n,r)=>n+r.parts[i],0);
        const repaid=wires.filter(w=>w.source).reduce((n,w)=>n+w.parts[i],0);
        check(role+' '+no+' 订单明细',await item.locator('[data-order-balance]').innerText(),
          '剩余应付 '+dollar(21-orderPaid[i])+' · 累计退回 '+dollar(refunded)+' · 累计重付 '+dollar(repaid));
      }
      for(const wire of wires){
        const entry=card(p,wire.ref),refund=returns.get(wire);
        const expected=orders.flatMap((no,i)=>{
          if(!wire.parts[i])return [];
          const returned=refund?.parts[i]||0;
          return [no+' · '+dollar(wire.parts[i])+(returned?' · 银行退回 '+dollar(returned)+' · 净分摊 '+dollar(wire.parts[i]-returned):'')];
        });
        check(role+' '+wire.ref+' 分摊',(await entry.locator('[data-payment-allocations] p').allTextContents()).sort(),expected.sort());
        const net=sum(wire.parts)-(refund?sum(refund.parts):0);
        const moneyLine='净付款 '+dollar(net)+' · 已确认到账 '+dollar(receipts.get(wire)||0)+(refund?' · 银行退回 '+dollar(sum(refund.parts)):'');
        assert((await entry.locator(':scope > p').allTextContents()).includes(moneyLine),wire.ref+' '+moneyLine);
        const children=wires.filter(w=>w.source===wire);
        const expectedLinks=children.map(w=>'重付流水 · '+w.ref+' · '+dollar(sum(w.parts)));
        if(wire===root){
          for(const w of wires.filter(w=>w.source?.source===root))expectedLinks.push('后续重付流水 · '+w.ref+' · '+dollar(sum(w.parts)));
        }
        if(wire.source)expectedLinks.push('原付款流水 · '+root.ref+' · $18.00');
        if(wire.source?.source)expectedLinks.push('上笔重付流水 · '+wire.source.ref+' · '+dollar(sum(wire.source.parts)));
        check(role+' '+wire.ref+' 关联流水',(await entry.locator('[data-settlement-jump]').allTextContents()).sort(),expectedLinks.sort());
        assert.equal(await entry.locator('[data-bank-return]').count(),refund?1:0);
        if(refund){
          const due=sourceDue.get(wire);
          const ordersReturned=orders.flatMap((no,i)=>refund.parts[i]?[[no,dollar(refund.parts[i])]]:[]).reverse();
          const bankRows=entry.locator('[data-bank-return="'+refund.ref+'"] .detail-row');
          check(role+' '+refund.ref+' 银行冲回',await bankRows.evaluateAll(rows=>
            rows.map(row=>[row.querySelector('span').textContent,row.querySelector('strong').textContent])),ordersReturned);
          const balanceLines=orders.flatMap((no,i)=>refund.parts[i]?[no+' · 已登记重付 '+dollar(refund.parts[i]-due[i])+' · 可重付余额 '+dollar(due[i])]:[]);
          check(role+' '+wire.ref+' 逐单可重付',(await entry.locator('[data-task-repay]').allTextContents()).sort(),balanceLines.sort());
          check(role+' '+wire.ref+' 来源余额',await entry.locator('[data-repay-balance] summary').innerText(),'本笔可重付余额 '+dollar(sum(due)));
        }
        if(status==='已结清'){
          await checkProof(entry,'付款凭证 1',wire.ref);
          if(refund)await checkProof(entry,'核查凭证',refund.ref);
        }
      }
    });
  }

  // Use the signed-in finance session and a valid fixture proof to exercise the server limit
  // even when the batch and the other source still have enough money.
  async function rejectExcess(amount,remaining){
    const result=await finance.evaluate(async({id,ref,amount})=>{
      const path='/api/supplier-settlements/'+id;
      const before=await (await fetch(path)).json();
      const source=before.payments.find(w=>w.reference===ref);
      const request={action:'pay',version:before.batch.version,replacesPaymentId:source.id,
        reference:'UAT8-OVER-'+amount,amount,requestId:crypto.randomUUID(),proofs:source.proofs};
      const response=await fetch(path+'/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
      const after=await (await fetch(path)).json();
      return [before.batch.remaining_cents,response.status,(await response.json()).error,after.batch.version===before.batch.version,
        after.payments.length===before.payments.length];
    },{id,ref:a.ref,amount});
    check('A 来源超额 '+dollar(amount),result,[remaining*100,409,'本次金额超过所选流水的可重付余额',true,true]);
  }

  await pay(a,12);
  await inspect('首次重付 A 7',37,30,[21,16],{rootDue:[0,5]});
  await pay(b,5);
  await inspect('首次重付 B 5',42,30,[21,21]);
  await partial(a);
  await inspect('A 实收 2',42,32,[21,21],{issue:5});
  await partial(b);
  await inspect('B 实收 2',42,34,[21,21],{issue:8});
  await returned(a,'UAT8-RETURN-A',[1,4]);
  await inspect('A 退回 5',37,34,[20,17],{aDue:[1,4],issue:3});
  await returned(b,'UAT8-RETURN-B',[0,3]);
  await inspect('B 退回 3',34,34,[20,14],{aDue:[1,4],bDue:3});
  await pay(a1,5,[b]);
  await inspect('A1 重付 2',36,34,[21,15],{aDue:[0,3],bDue:3});
  await rejectExcess(3.01,6);
  await pay(b1,3,[a]);
  await inspect('B1 重付 1',37,34,[21,16],{aDue:[0,3],bDue:2});
  await pay(a2,3,[b]);
  await inspect('A2 重付 3',40,34,[21,19],{bDue:2});
  await rejectExcess(0.01,2);
  await pay(b2,2);
  await inspect('B2 重付 2',42,34,[21,21]);
  for(const [wire,arrived] of [[b2,36],[a2,39],[b1,40],[a1,42]]){
    await received(wire);
    await inspect(wire.ref+' 确认到账',42,arrived,[21,21]);
  }
  for(const [p,role] of parties){
    const table=await settlementTab(p,role,'payments');
    for(const [i,no] of orders.entries()){
      await p.locator('#settlement-query').fill(no);
      check(role+' 按原单号查 '+no,(await table.locator('td.settlement-id small').allInnerTexts()).sort(),
        wires.filter(w=>w.parts[i]>0).map(w=>w.ref).sort());
    }
  }
}
module.exports={acceptOverlappingRepayments};
