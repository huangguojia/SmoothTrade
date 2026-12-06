const assert=require('node:assert/strict');
const {go,dollar}=require('./workspace-helpers.cjs');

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
  await drawer.getByRole('heading',{name:'本单收益',exact:true}).waitFor();
  const values=await drawer.locator('.portal-money-summary > span').evaluateAll(spans=>Object.fromEntries(
    spans.map(span=>[span.firstChild.textContent.trim(),span.querySelector('b').textContent])));
  await page.locator('#close-drawer').click();
  // Use the finance column names for comparisons across both workspaces.
  return {...values,'原差价':values['订单新增收益'],'已冲回差价':values['退款扣回的收益'],'一级净差价':values['本单净收益'],'状态':status};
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
module.exports={openHistoricalEarnings,readParentStatement,readParentWallet,openParentJournal,parentEntryRow,checkParentRefundJournal};
