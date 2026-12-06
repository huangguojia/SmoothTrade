const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {go, check, readRow, dollar} = require('./workspace-helpers.cjs');
const {returnForm, submitForm} = require('./channel-balance-reorder.cjs');
const {readParentStatement, checkListedOrder, checkParentRefundJournal} = require('./parent-earnings-helpers.cjs');
const {settlementTab, checkBatches} = require('./supplier-settlement-round.cjs');

async function supplierBooks(no,vendors,settled) {
  const snapshots = [];
  for(const [i,v] of vendors.entries()) {
    const [{state},{products},book] = await Promise.all(['state','suppliers/catalog','supplier-settlements'].map(path=>v.api(path)));
    const available = products.find(row=>row.sku===v.sku).availableQty;
    const purchases = state.purchases.filter(row=>row.sku===v.sku);
    const issues = state.orders.filter(row=>row.taskId);
    check(v.name+' 可用库存 / 入库记录数 / 出库件数及成本(美分)',
      [available,purchases.length,issues.map(row=>[row.sku,row.qty,row.costCents])],
      i===0?[1,1,[['CH-A',2,1000]]]:[null,0,[]]);
    const {id,amount,reference} = settled[i];
    assert.equal(book.batches.length,1);
    const [batch] = book.batches;
    check(v.name+' 结算单、状态、应结/已付/剩余/到账(美分)',
      [batch.id,batch.status,batch.total_cents,batch.paid_cents,batch.remaining_cents,batch.confirmed_cents],
      [id,'已结清',amount*100,amount*100,0,amount*100]);
    check(v.name+' 付款与可重复结算项',
      [book.payments.map(p=>[p.batch_id,p.reference,p.orderNos,p.amount_cents,p.receipt_status]),book.available.filter(r=>r.orderNo===no).length],
      [[[id,reference,[no],amount*100,'已到账']],0]);
    snapshots.push({purchases,issues,batch,payments:book.payments});
  }
  return snapshots;
}

async function checkAccounts(ctx,api,no,{status,refunded,pending,credit,margin}) {
  for(const [page,read,role,menu] of [[ctx.b,api.b,'B','订单售后'],[ctx.a,api.a,'A','渠道收益'],[ctx.finance,api.finance,'财务','渠道收益结算']]) {
    let row;
    if(page===ctx.a) row = await readParentStatement(page,no);
    else {
      await go(page,menu);
      row = await readRow(ctx.panel(page,'二级收退款与订单对账'),no);
    }
    check(role+' 原收 / 已退B / 待退B',['一级已收','已退二级','待退二级'].map(key=>row[key]),[39,refunded,pending].map(dollar));
    if(page!==ctx.b) {
      check(role+' 平台原扣 / 平台已退 / 净收益',['平台已扣','平台已退','一级净差价'].map(key=>row[key]),[33,credit,margin].map(dollar));
      await ctx.checkFunds(page,menu,[credit,0,credit].map(dollar));
    }
    const channels = await read('channels');
    const sale = channels.walletSales.find(s=>s.orderNo===no);
    assert.equal(sale.status,status,role+' 原单售后状态');
    if(page===ctx.b) {
      assert.equal(row['平台已扣'],undefined);
      check('B 逐单付款期间的充值余额(美分)',channels.childWallets.map(w=>w.available),[0]);
    } else assert.equal(sale.retailMethod,'direct');
  }
  console.log('原单状态',status,'A 可用 / 冻结',credit,0);
}

async function acceptSettledReturn(ctx,api,no,vendors,settled) {
  const {a,b,ops,finance} = ctx;
  const own = rows=>rows.filter(row=>row.orderNo===no);
  const reference = 'UAT-R2-CH-A-12';
  console.log('ROUND 2 签收及结清后退一件',no);
  const baseline = await supplierBooks(no,vendors,settled);
  const unchanged = async()=>assert.deepEqual(await supplierBooks(no,vendors,settled),baseline,'两家入出库与结清原账逐笔比对');
  await checkAccounts(ctx,api,no,{status:'已扣款',refunded:0,pending:0,credit:0,margin:6});
  const before = await api.finance('channels');
  const originals = own(before.walletEntries);
  assert.equal(own(before.refunds).length,0);
  const receipt = originals.find(row=>row.kind==='receipt'), charge = originals.find(row=>row.kind==='charge');
  assert.deepEqual([receipt.reference,receipt.amount,charge.amount],['UAT-R1-BUY-39',3900,3300]);

  console.log('B 提交 CH-A × 1');
  const request = await submitForm(b,await returnForm(b,no,2));
  assert.equal(request.status,200,JSON.stringify(request.result));
  await api.b('channels',request.body,200);
  console.log('B 重放同一退货申请 HTTP 200');
  const applied = await api.finance('channels');
  const [r] = own(applied.refunds);
  assert.equal(own(applied.refunds).length,1);
  check('SKU、件数、状态、申请退款/平台应退/冲回收益(美分)',
    [r.sku,r.qty,r.status,r.amount,r.credit,r.reversal],['CH-A',1,'待运营审核',1200,1000,200]);
  console.log('本次售后单',r.id);
  assert.deepEqual(own(applied.walletEntries),originals);
  await checkAccounts(ctx,api,no,{status:'退款审核中',refunded:0,pending:0,credit:0,margin:6});
  await unchanged();

  console.log('运营批准原售后');
  await go(ops,'订单管理');
  await ops.locator('[data-channel-review]').click();
  const approve = ops.locator('form[data-channel-action=approve_refund]').filter({has:ops.locator('[name=id][value="'+r.id+'"]')});
  const decision = await submitForm(ops,approve);
  assert.equal(decision.status,200,JSON.stringify(decision.result));
  await api.ops('channels',decision.body,200);
  await api.ops('channels',{...decision.body,requestId:randomUUID()},409);
  console.log('运营审批重放 HTTP 200，再次审批同笔售后 HTTP 409');
  const approved = await api.finance('channels');
  assert.deepEqual(own(approved.walletEntries).filter(e=>e.kind!=='credit'),originals);
  assert.equal(own(approved.walletEntries).filter(e=>e.kind==='credit').length,1);
  await checkAccounts(ctx,api,no,{status:'待一级退款',refunded:0,pending:12,credit:10,margin:4});
  await unchanged();

  console.log('A 登记退给 B',reference);
  await go(a,'渠道收益');
  await a.locator('[data-earnings-card=refund]').click();
  await a.locator('[data-earnings-work-order="'+no+'"]').click();
  const repay = a.locator('form[data-channel-action=parent_refund]').filter({has:a.locator('[name=id][value="'+r.id+'"]')});
  assert.equal(Number(await repay.locator('[name=amount]').inputValue()),12);
  await repay.locator('[name=reference]').fill(reference);
  await repay.locator('[name=voucher]').fill('验收模拟退款');
  const paid = await submitForm(a,repay);
  assert.equal(paid.status,200,JSON.stringify(paid.result));
  await api.a('channels',paid.body,200);
  await api.a('channels',{...paid.body,requestId:randomUUID()},409);
  console.log('A 退款重放 HTTP 200，再次登记同笔退款 HTTP 409');
  await checkAccounts(ctx,api,no,{status:'退款已登记',refunded:12,pending:0,credit:10,margin:4});
  await unchanged();

  const final = await api.finance('channels'), entries = own(final.walletEntries), refunds = own(final.refunds);
  assert.deepEqual(entries.filter(e=>e.kind!=='repay'),own(approved.walletEntries));
  assert.equal(entries.length,5);
  assert.equal(refunds.length,1);
  assert.deepEqual([refunds[0].id,refunds[0].reference,refunds[0].status],[r.id,reference,'已退款']);
  for(const [kind,amount,source] of [['credit',1000,charge],['repay',1200,receipt]]) {
    const entry = entries.find(e=>e.kind===kind);
    check(kind+' 金额(美分) / 售后 / 原流水',[entry.amount,entry.refundId,entry.sourceId],[amount,r.id,source.id]);
    console.log('流水',kind,entry.id,'原流水',source.id);
  }
  const bStatement = own((await api.b('state')).state.distributorStatement);
  check('B 往来账原收退款流水',bStatement.map(e=>[e.reference,e.amount]),[[receipt.reference,39],[reference,12]]);
  for(const [page,role,menu] of [[b,'B','订单售后'],[finance,'财务','渠道收益结算']]) {
    await go(page,menu);
    const history = ctx.panel(page,'售后退款记录');
    const row = await readRow(history,reference);
    check(role+' 售后单回查',[row['系统订单号'],row['售后单号'],row['退款项目'],row['状态']],[no,r.id,'CH-A × 1','已退款']);
    const journal = await readRow(ctx.panel(page,'预存款与收退款流水'),reference);
    assert.equal(journal['金额'],'$12.00');
    assert((journal['原支付流水']||journal['关联流水']).includes(receipt.reference));
    await history.getByRole('button',{name:no,exact:true}).click();
    await page.locator('#action-drawer.show #drawer-title').filter({hasText:no}).waitFor();
    await page.locator('#close-drawer').click();
  }
  const record = (await api.finance('finance/records')).records.find(row=>row.orderNo===no);
  check('财务原单操作费 / 物流费 / 平台原扣 / 商品退款',[record.operation,record.logisticsCharge,record.settled,record.afterSaleRefund],[3,0,33,10]);
  await go(a,'渠道收益');
  await a.locator('[data-earnings-tab=orders]').click();
  await checkListedOrder(a,no,[39,12,27,33,10,23,4],[39,12,33,10,6,2],{settledRefund:true});
  await checkParentRefundJournal(a,no,refunds,receipt,charge);
  await a.locator('#close-drawer').click();
  const remaining = await returnForm(b,no,1);
  check('原单剩余可退 SKU',await remaining.locator('[name=sku] option').allTextContents(),['CH-A · 可退 1 件','CH-B · 可退 1 件']);
  const states = new Map(settled.map(s=>[s,'已结清']));
  for(const [page,role,visible] of [[ops,'运营',settled],[finance,'财务',settled],...settled.map(v=>[v.page,'供应商',[v]])]) {
    await checkBatches(page,role,visible,states,no);
    const content = await settlementTab(page,role,'payments');
    await page.locator('#settlement-query').fill(no);
    check(role+' 原单已到账流水数',await content.locator('[data-focus-payment]').count(),visible.length);
  }
  console.log('PASS 第二轮',no,'B 退款 12、净付 27；平台退 A 10、净扣 23；A 净收益 4；自营余 1；两家已结清 16 / 7');
}
module.exports = {acceptSettledReturn};
