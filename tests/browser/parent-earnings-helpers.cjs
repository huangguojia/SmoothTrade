const assert=require('node:assert/strict');
const {go,dollar}=require('./workspace-helpers.cjs');

const reconciliationLabels=[['received','下单实付'],['refunded','已退金额'],['retailNet','退款后实付'],
  ['charged','平台原扣金额'],['credits','平台已退金额'],['platformNet','退款后实际扣款'],['net','本单净收益']];

async function checkReconciliationSummary(summary,amounts,breakdowns){
  await summary.waitFor();
  assert.deepEqual(await summary.locator('dt').allTextContents(),reconciliationLabels.map(([,label])=>label));
  for(const [i,[key,label]] of reconciliationLabels.entries()){
    assert.equal(await summary.locator('[data-earnings-value="'+key+'"]').innerText(),dollar(amounts[i]),label);
  }
  if(breakdowns){
    const formulas=await summary.locator('small:has([data-earnings-part])').allTextContents();
    assert.deepEqual(formulas,[
      '下单实付 '+dollar(breakdowns[0])+' − 已退金额 '+dollar(breakdowns[1]),
      '平台原扣金额 '+dollar(breakdowns[2])+' − 平台已退金额 '+dollar(breakdowns[3]),
      '订单新增收益 '+dollar(breakdowns[4])+' − 退款扣回的收益 '+dollar(breakdowns[5])
    ]);
  }
}
async function checkListedOrder(page,no,amounts,breakdowns,{goodsBasis,prices,timing,settledRefund=false}={}){
  const table=page.locator('[data-earnings-results] table');
  const link=table.locator('[data-channel-parent-order="'+no+'"]');
  const row=table.locator('tbody tr').filter({has:page.locator('[data-channel-parent-order="'+no+'"]')});
  const headers=await table.getByRole('columnheader').allTextContents();
  const cells=await row.locator('.portal-cell-value').allInnerTexts();
  for(const [i,[,label]] of reconciliationLabels.entries()){
    assert.equal(cells[headers.indexOf(label)],dollar(amounts[i]),no+' '+label);
  }
  await link.click();
  const detail=page.getByRole('dialog',{name:no,exact:true});
  await checkReconciliationSummary(detail.locator('[data-earnings-order-detail]'),amounts,breakdowns);
  if(goodsBasis){
    const text=await detail.locator('[data-earnings-goods-basis]').innerText();
    assert(text.includes(goodsBasis));
  }
  if(prices){
    for(const [key,amount] of Object.entries(prices)){
      assert.equal(await detail.locator('[data-earnings-price="'+key+'"]').innerText(),dollar(amount),no+' '+key);
    }
  }
  if(timing)assert.match(await detail.locator('[data-earnings-timing]').innerText(),timing);
  if(settledRefund){
    const wallet=detail.locator('section').filter({has:page.getByRole('heading',{name:'本单一级预存款',exact:true})});
    const entry=kind=>wallet.locator('tbody tr').filter({has:page.locator('td:nth-child(2) .portal-cell-value').and(page.getByText(kind,{exact:true}))});
    const charge=entry('审核扣款'),credit=entry('退回预存款');
    const chargeId=await charge.locator('[data-earnings-ledger-id]').getAttribute('data-earnings-ledger-id');
    const creditId=await credit.locator('[data-earnings-ledger-id]').getAttribute('data-earnings-ledger-id');
    const visibleAmount=label=>cells[headers.indexOf(label)];
    assert.equal(await charge.locator('td:nth-child(3) .portal-cell-value').innerText(),visibleAmount('平台原扣金额'));
    assert.equal(await credit.locator('td:nth-child(3) .portal-cell-value').innerText(),visibleAmount('平台已退金额'));
    assert.equal(await credit.locator('[data-earnings-related="'+chargeId+'"]').count(),1);
    assert.equal(await charge.locator('[data-earnings-related="'+creditId+'"]').count(),1);
    const cents=label=>Math.round(Number(visibleAmount(label).replace(/[$,]/g,''))*100);
    assert.equal(cents('退款后实付')-cents('退款后实际扣款'),cents('本单净收益'),no+' 已结清的净收支差额');
  }
  await page.locator('#close-drawer').click();
}

async function openHistoricalEarnings(page){
  await page.locator('[data-earnings-legacy]').waitFor();
  if(!await page.locator('[data-earnings-history]').isVisible())await page.locator('[data-earnings-legacy]').click();
}

async function readParentStatement(page,no){
  await go(page,'渠道收益');
  await page.locator('[data-earnings-tab=orders]').click();
  const row=page.locator('[data-earnings-results] tbody tr').filter({has:page.locator('[data-channel-parent-order="'+no+'"]')});
  const status=await row.locator('.portal-cell-value').last().locator('span').first().innerText();
  await row.locator('[data-channel-parent-order]').click();
  const drawer=page.getByRole('dialog',{name:no,exact:true});
  const summary=drawer.locator('[data-earnings-order-detail]');
  await summary.waitFor();
  const values=await drawer.locator('.portal-money-summary > span').evaluateAll(spans=>Object.fromEntries(
    spans.map(span=>[span.firstChild.textContent.trim(),span.querySelector('b').textContent])));
  const parts=await summary.locator('[data-earnings-part]').evaluateAll(spans=>Object.fromEntries(
    spans.map(span=>[span.dataset.earningsPart,span.textContent])));
  const net=await summary.locator('[data-earnings-value=net]').innerText();
  await page.locator('#close-drawer').click();
  // Use the finance column names for comparisons across both workspaces.
  return {...values,'一级已收':parts.received,'已退二级':parts.refunded,'平台已扣':parts.charged,'平台已退':parts.credits,
    '原差价':parts.gross,'已冲回差价':parts.reversal,'一级净差价':net,'状态':status};
}
async function readParentWallet(page){
  await go(page,'渠道收益');
  await page.locator('[data-earnings-wallet]').click();
  const values=page.locator('[data-portal-detail] .portal-money-summary b');
  await values.first().waitFor();
  const [available,frozen,balance]=await values.allTextContents();
  return {'可用':available,'冻结':frozen,'账面余额':balance};
}

async function openParentJournal(page){
  await go(page,'渠道收益');
  await page.locator('[data-earnings-tab=journal]').click();
  await page.locator('.earnings-filters [name=period]').selectOption('all');
}

function parentEntryRow(page,id){
  return page.locator('[data-earnings-results] tbody tr').filter({
    has:page.locator('td:nth-child(2) [data-earnings-entry="'+id+'"]')
  });
}
async function checkParentRefundJournal(page,no,refunds,receipt,charge){
  await openParentJournal(page);
  for(const refund of refunds){
    const credit=parentEntryRow(page,refund.creditId);
    const repayment=page.locator('[data-earnings-results] tbody tr').filter({
      has:page.locator('td:nth-child(6)').getByText(refund.reference,{exact:true})
    });
    assert((await credit.innerText()).includes(charge.id));
    assert((await repayment.innerText()).includes(receipt.reference));
    for(const [row,amount] of [[credit,refund.credit],[repayment,refund.amount]]){
      assert.equal(await row.locator('td:nth-child(5) .portal-cell-value').innerText(),dollar(amount/100));
      assert.equal(await row.locator('td:nth-child(2) [data-channel-parent-order]').innerText(),no);
    }
  }
  await parentEntryRow(page,refunds.at(-1).creditId).locator('td:nth-child(2) [data-channel-parent-order]').click();
  const drawer=page.getByRole('dialog',{name:no,exact:true});
  const list=drawer.locator('section').filter({has:page.getByRole('heading',{name:'售后退款记录',exact:true})});
  await list.waitFor();
  assert.equal(await list.locator('tbody tr').count(),refunds.length);
  for(const refund of refunds){
    const row=list.locator('tr').filter({has:page.getByText(refund.id,{exact:true})});
    const values=await row.locator('.portal-cell-value').allInnerTexts();
    assert.deepEqual(values.slice(0,4),[refund.id,refund.kind==='goods'?refund.sku+' × '+refund.qty:'取消 / 驳回退款','已退款',dollar(refund.amount/100)]);
    assert(values[4].includes(refund.reference) && values[4].includes(refund.creditId));
  }
  return drawer;
}
module.exports={openHistoricalEarnings,readParentStatement,readParentWallet,openParentJournal,parentEntryRow,checkParentRefundJournal,
  checkReconciliationSummary,checkListedOrder};
