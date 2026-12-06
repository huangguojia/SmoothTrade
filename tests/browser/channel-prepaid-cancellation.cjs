const assert=require('node:assert/strict');
const {go,write,readRow}=require('./workspace-helpers.cjs');
const {readParentStatement}=require('./parent-earnings-helpers.cjs');

async function cancelSecondOrder({a,b,finance,ops,s1,s2,panel,submit,purchase,review,checkFunds},first,count=2) {
  const expected=(...amounts)=>amounts.map(n=>'$'+n.toFixed(2));
  async function checkPair(p,menu,second,posted) {
    await go(p,menu);
    const sales=panel(p,'二级收退款与订单对账');
    const keys=['一级已收','已退二级','待退二级'];
    if(p!==b)keys.push('平台已扣','平台已退','原差价','已冲回差价','一级净差价');
    const saleRow=no=>p===a?readParentStatement(a,no):readRow(sales,no);
    const row1=await saleRow(first),row2=await saleRow(second);
    const one=[39,12,0,33,10,6,2,4],two=[39,posted?39:0,posted?0:39,33,33,6,6,0];
    for(const [row,amounts] of [[row1,one],[row2,two]])
      assert.deepEqual(keys.map(k=>row[k]),expected(...amounts.slice(0,keys.length)));
    assert.equal(row2['状态'],posted?'已取消':'待一级退款');
    const journal=panel(p,'预存款与收退款流水');
    const entry=(no,kind)=>journal.locator('tbody tr').filter({has:p.getByRole('cell',{name:no,exact:true})})
      .filter({has:p.getByRole('cell',{name:kind,exact:true})});
    if(p===b){
      assert.equal(await journal.getByText('资金来源与去向',{exact:true}).count(),0);
      assert.match(await entry(first,'一级退给二级').innerText(),/UI-RET-12/);
      assert.equal(await entry(second,'一级退给二级').count(),posted?1:0);
      if(posted)assert.match(await entry(second,'一级退给二级').innerText(),/UI-RET2-39/);
    }else if(p===a){
      await p.locator('[data-earnings-tab=journal]').click();
      const table=p.locator('[data-earnings-results]');
      const row=(order,kind)=>table.locator('tbody tr').filter({has:p.locator('[data-channel-parent-order="'+order+'"]')})
        .filter({has:p.getByText(kind,{exact:true})});
      const hold=row(second,'冻结');
      const sources=hold.locator('[data-funding-source]');
      assert((await sources.allTextContents()).some(text=>text.includes(first) && text.includes('$10.00')));
      assert((await sources.allTextContents()).some(text=>text.includes('UI-DEP-23') && text.includes('$23.00')));
      const credit=row(first,'退回预存款').locator('[data-funding-use]');
      assert((await credit.allTextContents()).some(text=>text.includes(second) && text.includes('$10.00')));
      const deposit=table.locator('tbody tr').filter({has:p.getByText('UI-DEP-23',{exact:true})}).filter({has:p.getByText('充值到账',{exact:true})});
      assert((await deposit.locator('[data-funding-use]').allTextContents()).some(text=>text.includes(second) && text.includes('$23.00')));
    }else{
      const sources=await entry(second,'冻结').innerText();
      assert(sources.includes(first+' · 退回预存款 · $10.00'));
      assert(sources.includes('UI-DEP-23 · 充值到账 · $23.00'));
      assert((await entry(first,'退回预存款').innerText()).includes(second+' · 冻结 · $10.00'));
      assert((await entry('充值','充值到账').filter({hasText:'UI-DEP-23'}).innerText()).includes(second+' · 冻结 · $23.00'));
    }
  }
  await checkFunds(a,'渠道收益',expected(10,0,10));
  await purchase('预存款第二单',true);
  await go(finance,'渠道收益结算');
  await submit(finance,'topup',{amount:23,reference:'UI-DEP-23',voucher:'DEP2'});
  await checkFunds(finance,'渠道收益结算',expected(33,0,33));
  const second=await purchase('预存款第二单');
  await checkFunds(a,'渠道收益',expected(0,33,33));
  await submit(a,'parent_receipt',{amount:39,reference:'UI-BUY2-39',voucher:'BUY2'});
  await review(second,true);
  await checkFunds(finance,'渠道收益结算',expected(0,0,0));
  const charged=await readRow(panel(finance,'二级收退款与订单对账'),second);
  assert.deepEqual(['一级已收','平台已扣','平台已退','一级净差价'].map(k=>charged[k]),expected(39,33,0,6));
  await go(b,'我的订单');await b.locator('[data-request-cancel="'+second+'"]').click();
  const drawer=b.locator('#drawer-content');
  assert.match(await drawer.innerText(),/一级应退给二级\s*\$39\.00/);
  assert.doesNotMatch(await drawer.innerText(),/33\.00|一级预存款/);
  await b.locator('#cancel-request-reason').fill('审核扣款后、两家发货前取消');
  await write(b,b.locator('[data-submit-cancel-request="'+second+'"]'),'/request_cancel');
  await go(ops,'订单管理');await ops.locator('[data-review-cancel="'+second+'"]').click();
  const reviewText=await ops.locator('#drawer-content').innerText();
  assert.match(reviewText,/平台将退回一级预存款\s*\$33\.00/);
  assert.match(reviewText,/一级应退给二级\s*\$39\.00/);
  await ops.locator('#cancel-review-note').fill('两家均未发货');
  await write(ops,ops.locator('[data-cancel-decision="approve"]'),'/decide_cancel');
  for(const [p,menu] of [[finance,'渠道收益结算'],[a,'渠道收益'],[b,'订单售后']])await checkPair(p,menu,second,false);
  await checkFunds(a,'渠道收益',expected(33,0,33));
  await submit(a,'parent_refund',{amount:39,reference:'UI-RET2-39',voucher:'RET2'});
  for(const [p,menu] of [[finance,'渠道收益结算'],[a,'渠道收益'],[b,'订单售后']])await checkPair(p,menu,second,true);
  await checkFunds(finance,'渠道收益结算',expected(33,0,33));
  await go(a,'My Portal');
  const portal=a.locator('#channel-panel');
  const cards=portal.locator('.metric');
  await cards.first().waitFor();
  assert.deepEqual(await cards.locator('strong').allTextContents(),['$33.00','1',String(count),'$27.00']);
  await portal.locator('.metric [data-portal-view="orders"]').click();
  const orders=panel(a,'下级订单');
  assert.equal((await readRow(orders,first))['一级净差价'],'$4.00');
  assert.equal((await readRow(orders,second))['一级净差价'],'$0.00');
  await go(b,'我的订单');await b.locator('[data-order-detail="'+second+'"]').click();
  assert.match(await drawer.innerText(),/一级已退给二级\s*\$39\.00/);
  assert.match(await drawer.innerText(),/一级待退给二级\s*\$0\.00/);
  for(const p of [s1,s2])await checkStoppedShipment(p,second);
  console.log('PASS two-order prepaid reconciliation',first,second,'B net 27/0, platform net 23/0, A margins 4/0, wallet 33 available / 0 frozen');
}
async function checkStoppedShipment(page,orderNo) {
  await go(page,'订单管理');
  const table=page.locator('.supplier-orders-table');
  const row=await readRow(table,orderNo);
  assert.equal(row['发货状态'],'已停止');
  assert.equal(row['物流'],'—');
  await table.locator('tr').filter({hasText:orderNo}).getByRole('button',{name:'查看详情'}).click();
  const drawer=page.locator('#drawer-content');
  await drawer.getByText('尚未上传物流',{exact:true}).waitFor();
  assert.equal(await drawer.locator('[data-unified-submit="ship"]').count(),0);
}
module.exports={cancelSecondOrder,checkStoppedShipment};
