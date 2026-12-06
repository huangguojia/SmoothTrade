const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {go,write,readRow,readWalletTotals,dollar}=require('./workspace-helpers.cjs');
const {readParentStatement,readParentWallet,openParentJournal,parentEntryRow}=require('./parent-earnings-helpers.cjs');

const panel=(page,name)=>page.locator('section.panel').filter({has:page.getByRole('heading',{name,exact:true})});
const amountFields=(row,keys)=>keys.map(k=>row[k]);

async function checkSalePages({a,b,finance},no,initial,status){
  const cancelled=status==='已取消';
  for(const [p,menu] of [[a,'渠道收益'],[finance,'渠道收益结算'],[b,'订单售后']]){
    if(p!==a)await go(p,menu);
    const sale=p===a?await readParentStatement(p,no):await readRow(panel(p,'二级收退款与订单对账'),no);
    assert.equal(sale['状态'],status);
    assert.deepEqual(amountFields(sale,['二级应付','一级已收','已退二级','待退二级']),[39,39,cancelled?39:0,0].map(dollar));
    if(p===b)continue;
    assert.deepEqual(amountFields(sale,['本单冻结','平台已扣','平台已退','原差价','已冲回差价','一级净差价']),
      [0,33,cancelled?33:0,6,cancelled?6:0,cancelled?0:6].map(dollar));
    const wallet=p===a?await readParentWallet(p):await readRow(panel(p,'一级预存款'),'Demo Distributor');
    const available=initial+(cancelled?33:0);
    assert.deepEqual(amountFields(wallet,['可用','冻结','账面余额']),[available,0,available].map(dollar));
  }
}

async function openWalletPages({a,b,finance},childId,returned){
  const books=[];
  for(const [page,menu] of [[b,'我的充值'],[a,'管理下级'],[finance,'渠道收益结算']]){
    await go(page,menu);
    if(page===a)await page.locator('[data-manage=history][data-child="'+childId+'"]').click();
    const book=panel(page,page===b?'我的充值':'下级充值与余额');
    if(page===finance)await book.locator('[data-child-funds-select]').selectOption(childId);
    const summary=await readWalletTotals(book);
    assert.deepEqual(amountFields(summary,['可用余额','累计充值','累计余额支付','累计退回余额']),
      [returned?60:21,60,54,returned?54:15].map(dollar));
    books.push([page,panel(page,page===a?'交易流水':'余额变动流水').locator('table')]);
  }
  return books;
}

async function checkOriginal(p,pages,line,no,repay,receipt,earnings=false){
  const trigger=earnings?line.locator('td:nth-child(2) [data-channel-parent-order]'):line.getByRole('button',{name:no,exact:true});
  await trigger.click();
  if(p===pages.a){
    const dialog=p.getByRole('dialog',{name:no,exact:true});
    await dialog.getByText('已取消',{exact:true}).first().waitFor();
    const section=name=>dialog.locator('section').filter({has:p.getByRole('heading',{name,exact:true})});
    assert.deepEqual(await section('本单一级预存款').locator('b').allTextContents(),[30,3,0,33,33].map(dollar));
    const retail=section('原单全部收退款');
    assert.deepEqual(await retail.locator('.portal-money-summary b').allTextContents(),(earnings?[39,39,39,0,0]:[39,39,0]).map(dollar));
    const refund=retail.locator('tbody tr').filter({has:earnings?p.locator('[data-earnings-ledger-id="'+repay.id+'"]'):p.getByText(repay.reference,{exact:true})});
    assert((await refund.innerText()).includes(receipt.reference));
  }else{
    await p.locator('#drawer-content').getByText('二级丙',{exact:true}).first().waitFor();
    assert((await p.locator('#drawer-title').innerText()).includes(no));
    const text=await p.locator('#drawer-content').innerText();
    assert.match(text,/已取消/);assert.match(text,/已退回二级充值余额\s*\$39\.00/);
    if(p===pages.finance)assert.match(text,/平台已退回一级预存款\s*\$33\.00/);
    else assert(!text.includes('平台已退回一级预存款'));
  }
  await p.locator('#close-drawer').click();
}

async function approve(page,no,note){
  const path='/api/orders/'+no+'/actions/decide_cancel';
  await page.locator('#cancel-review-note').fill(note);
  const [r]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname===path),
    page.locator('[data-cancel-decision=approve]').click()]);
  return r.status();
}

async function acceptBalanceCancellation(origin,password,childPassword,no,initial){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    const roles=[['distributor',password],['channel.child.c',childPassword],['finance',password],['operations',password]];
    const login=async([username,pwd])=>{
      const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
      assert((await page.request.post(origin+'/api/login',{data:{username,password:pwd}})).ok());
      await page.goto(origin);page.setDefaultTimeout(10000);return page;
    };
    const [a,b,finance,ops,secondOps]=await Promise.all([...roles,roles[3]].map(login));
    const [parent,child,read]=await Promise.all(roles.slice(0,3).map(args=>signIn(origin,...args)));
    const pages={a,b,finance},own=entries=>entries.filter(e=>e.orderNo===no);
    const before=await read('channels'),sale=own(before.walletSales)[0];
    assert.deepEqual([sale.child,sale.stage,sale.fulfillmentStatus,sale.refunded,sale.credits],['二级丙','charged','待发货',0,0]);
    const [hold,receipt,charge]=own(before.walletEntries);
    assert.deepEqual(own(before.walletEntries).map(e=>[e.kind,e.amount]),[['hold',3300],['receipt',3900],['charge',3300]]);
    assert.equal(charge.sourceId,hold.id);assert.equal(receipt.retailMethod,'balance');
    assert.equal(own(before.refunds).length,0);
    await checkSalePages(pages,no,initial,'已扣款');
    await openWalletPages(pages,sale.childId,false);

    const reason='丙申请发货前整单取消，余额支付原路退回';
    await go(b,'我的订单');await b.locator('[data-request-cancel="'+no+'"]').click();
    assert.match(await b.locator('#drawer-content').innerText(),/将退回二级充值余额\s*\$39\.00/);
    await b.locator('#cancel-request-reason').fill(reason);
    await write(b,b.locator('[data-submit-cancel-request="'+no+'"]'),'/request_cancel');
    const request='orders/'+no+'/actions/request_cancel';
    await child(request,{reason},409);
    const pending=await read('channels');
    assert.deepEqual(pending.walletEntries,before.walletEntries);assert.deepEqual(pending.childWallets,before.childWallets);
    await checkSalePages(pages,no,initial,'取消待审核');
    const pendingBooks=await openWalletPages(pages,sale.childId,false);
    for(const p of [ops,secondOps]){
      await go(p,'订单管理');await p.locator('[data-review-cancel="'+no+'"]').click();
      const text=await p.locator('#drawer-content').innerText();
      assert.match(text,/平台将退回一级预存款\s*\$33\.00/);assert.match(text,/将退回二级充值余额\s*\$39\.00/);
    }
    const statuses=await Promise.all([ops,secondOps].map(p=>approve(p,no,'已核实尚未发货，同意取消')));
    assert.deepEqual(statuses.sort(),[200,409]);
    const posted=await read('channels'),[credit,repay]=posted.walletEntries.slice(-2);
    assert.deepEqual(posted.walletEntries.slice(0,-2),before.walletEntries);
    assert.deepEqual([credit.kind,credit.orderNo,credit.amount,credit.sourceId,credit.availableAfter,credit.frozenAfter],
      ['credit',no,3300,charge.id,(initial+33)*100,0]);
    assert.deepEqual([repay.kind,repay.orderNo,repay.amount,repay.sourceId,repay.childId,repay.retailMethod,repay.refundId],
      ['repay',no,3900,receipt.id,sale.childId,'balance',credit.refundId]);
    const refunds=own(posted.refunds);
    assert.equal(refunds.length,1);
    assert.deepEqual([refunds[0].id,refunds[0].status,refunds[0].creditId,refunds[0].reference],[credit.refundId,'已退款',credit.id,repay.reference]);
    const book=posted.childWallets.find(w=>w.childId===sale.childId);
    assert.deepEqual(book.entries.slice(0,-1),before.childWallets.find(w=>w.childId===sale.childId).entries);
    assert.deepEqual(posted.childWallets.filter(w=>w.childId!==sale.childId),before.childWallets.filter(w=>w.childId!==sale.childId));
    await child(request,{reason},409);
    await parent('channels',{action:'parent_refund',id:credit.refundId,amount:39,requestId:randomUUID(),reference:'REPEAT-'+no,voucher:'TEST-RETRY'},409);
    const after=await read('channels');
    for(const field of ['walletEntries','wallets','childWallets','refunds'])assert.deepEqual(after[field],posted[field]);
    for(const api of [parent,child]){
      const data=await api('channels');
      assert.deepEqual(data.childWallets.find(w=>w.childId===sale.childId),book);
      if(api===child)assert.deepEqual(own(data.walletEntries).map(e=>[e.kind,e.amount,e.originalPaymentReference]),
        [['receipt',3900,undefined],['repay',3900,receipt.reference]]);
    }
    // The three tabs still show the payment row from before approval. Opening it must fetch the refunded order.
    for(const [p,table] of pendingBooks){
      const payment=table.locator('tr').filter({has:p.getByRole('cell',{name:receipt.reference,exact:true})});
      await checkOriginal(p,pages,payment,no,repay,receipt);
    }
    for(const [p,table] of await openWalletPages(pages,sale.childId,true)){
      const line=table.locator('tr').filter({has:p.getByRole('cell',{name:repay.reference,exact:true})});
      const displayed=await readRow(table,repay.reference);
      const amountColumn=p===a?'金额 (USD)':'变动金额';
      assert.deepEqual(['业务',amountColumn,'变动后余额','系统订单号','流水号','原支付流水'].map(k=>displayed[k]),
        ['退款退回余额',p===a?'$39.00':'+$39.00','$60.00',no,repay.reference,receipt.reference]);
      await checkOriginal(p,pages,line,no,repay,receipt);
    }
    await checkSalePages(pages,no,initial,'已取消');
    for(const p of [a,finance]){
      if(p===a){
        await openParentJournal(p);
        const creditRow=parentEntryRow(p,credit.id),repayRow=parentEntryRow(p,repay.id);
        assert((await creditRow.innerText()).includes(charge.id));
        await checkOriginal(p,pages,creditRow,no,repay,receipt,true);
        assert((await repayRow.innerText()).includes(receipt.reference));
        continue;
      }
      const journal=panel(p,'预存款与收退款流水'),row=journal.locator('tr')
        .filter({has:p.getByRole('cell',{name:credit.id,exact:true})});
      assert((await row.innerText()).includes(charge.id));
      await checkOriginal(p,pages,row,no,repay,receipt);
      const refund=await readRow(journal,repay.reference);
      assert.equal(refund['关联流水'],'二级余额支付 · '+receipt.reference+' · $39.00');
    }
    const record=(await read('finance/records')).records.find(r=>r.orderNo===no);
    assert.deepEqual([record.settled,record.afterSaleRefund,record.cashReceived,record.productCost],[33,33,0,0]);
    console.log('PASS balance cancellation',JSON.stringify({no,parent:[initial,initial+33],child:[21,60],margin:[6,0],statuses,
      receipt:receipt.reference,repay:repay.reference,charge:charge.id,credit:credit.id,refund:credit.refundId}));
  }finally{await browser.close();}
}
module.exports={acceptBalanceCancellation};
