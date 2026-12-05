const assert=require('node:assert/strict');
const {go,readRow}=require('./workspace-helpers.cjs');

async function verifyPortalSample({a,b,finance},{orderCount,start,end}){
  await go(a,'My Portal');
  const portal=a.locator('#channel-panel'),cards=portal.locator('.metric strong');
  const summary=portal.locator('.portal-results table');
  const input=portal.locator('[name=child]');
  const preset=portal.locator('[name=period]');
  const detail=portal.locator('[data-portal-detail]');
  const expected=['$10.00','1',String(orderCount),'$54.00'];
  await summary.waitFor();
  await input.fill('channel.child');
  if(start){
    await portal.locator('[name=start]').fill(start);
    await portal.locator('[name=end]').fill(end);
  }
  assert.deepEqual(await cards.allTextContents(),expected);
  const child=await readRow(summary,'channel.child');
  assert.deepEqual(['支付总额','退款总额','净消费','当前充值余额'].map(k=>child[k]),['$117.00','$63.00','$54.00','$23.00']);
  await summary.locator('[data-portal-view="ledger"]').click();
  const ledger=detail.locator('tbody tr');
  assert.equal(await ledger.count(),6);
  const byOrder=new Map();
  for(const tr of await ledger.all()){
    const cells=await tr.locator('td').allInnerTexts();
    const [,day,no,childName,kind,amount,,ref,original]=cells;
    assert.equal(childName,'二级甲');
    if(!byOrder.has(no))byOrder.set(no,{});
    byOrder.get(no)[kind]={amount,day,ref,original};
  }
  assert.equal(byOrder.size,3);
  assert.deepEqual([...byOrder.values()].map(v=>v['退款'].amount).sort(),['$12.00','$12.00','$39.00']);
  for(const [no,v] of byOrder){
    assert.equal(v['支付'].amount,'$39.00');
    assert.equal(v['退款'].original,v['支付'].ref);
    await detail.locator('[data-portal-original="'+no+'"]').first().click();
    const drawer=a.locator('#drawer-content');
    await drawer.getByRole('heading',{name:'原单全部收退款'}).waitFor();
    assert.match(await drawer.innerText(),/CH-A/);
    for(const entry of [v['支付'],v['退款']])assert((await drawer.innerText()).includes(entry.ref));
    await a.locator('#close-drawer').click();
  }
  await detail.locator('.portal-switch [data-portal-view="orders"]').click();
  for(const [no,v] of byOrder){
    const row=await readRow(detail.locator('table'),no);
    const net=Number(v['支付'].amount.slice(1))-Number(v['退款'].amount.slice(1));
    assert.deepEqual([row['原单实付'],row['原单已退'],row['原单净消费']],[v['支付'].amount,v['退款'].amount,'$'+net.toFixed(2)]);
  }
  for(const [p,menu] of [[b,'订单售后'],[finance,'渠道收益结算']]){
    await go(p,menu);
    const panel=title=>p.locator('section.panel').filter({has:p.getByRole('heading',{name:title,exact:true})});
    const sales=panel('二级收退款与订单对账'),journal=panel('预存款与收退款流水');
    await journal.locator('table').waitFor();
    const headings=await journal.locator('thead th').allInnerTexts();
    const refColumn=headings.indexOf('流水号')+1;
    assert(refColumn>0);
    let paid=0,refund=0;
    for(const [no,v] of byOrder){
      const row=await readRow(sales,no);
      assert.deepEqual([row['一级已收'],row['已退二级']],[v['支付'].amount,v['退款'].amount]);
      paid+=Number(row['一级已收'].slice(1));refund+=Number(row['已退二级'].slice(1));
      for(const e of [v['支付'],v['退款']]){
        const tr=journal.locator('tbody tr').filter({has:p.locator('td:nth-child('+refColumn+')').and(p.getByRole('cell',{name:e.ref,exact:true}))});
        assert.equal(await tr.count(),1);
        const cols=await tr.locator('td').allInnerTexts();
        assert(cols.includes(e.day) && cols.includes(e.amount) && cols.includes(no));
      }
    }
    assert.deepEqual([paid,refund,paid-refund],[117,63,54]);
  }
  await preset.selectOption('previous');
  assert.deepEqual(await cards.allTextContents(),['$10.00','1','0','$0.00']);
  await preset.selectOption('month');
  await input.fill('无匹配下级');
  assert.deepEqual(await cards.allTextContents(),['$10.00','1','0','$0.00']);
  await input.fill('channel.child');await go(a,'My Portal');
  assert.equal(await input.inputValue(),'channel.child');
  assert.deepEqual(await cards.allTextContents(),expected);
  await summary.locator('[data-portal-view="balance"]').click();
  await a.getByRole('heading',{name:'下级充值与余额',exact:true}).waitFor();
  await go(a,'My Portal');
  console.log('PASS portal and original-order links, A/B/finance agree on 117 paid, 63 refunded, 54 net:',[...byOrder.keys()].join(', '));
}
module.exports={verifyPortalSample};
