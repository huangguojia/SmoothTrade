const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {go,write,readRow,dollar}=require('./workspace-helpers.cjs');
const {readParentStatement,readParentWallet}=require('./parent-earnings-helpers.cjs');

const panel=(page,name)=>page.locator('section.panel').filter({has:page.getByRole('heading',{name,exact:true})});
const stageNames=['已扣款','取消待审核','待一级退款','已取消'];

async function checkPages({a,b,finance},no,initial,stage){
  const approved=stage>=2,settled=stage===3,available=initial+(approved?13:0);
  for(const [p,menu] of [[a,'渠道收益'],[b,'订单售后'],[finance,'渠道收益结算']]){
    if(p!==a)await go(p,menu);
    const sale=p===a?await readParentStatement(p,no):await readRow(panel(p,'二级收退款与订单对账'),no);
    assert.equal(sale['状态'],stageNames[stage]);
    assert.deepEqual(['二级应付','一级已收','已退二级','待退二级'].map(k=>sale[k]),
      [15,15,settled?15:0,stage===2?15:0].map(dollar));
    if(p===b)continue;
    assert.deepEqual(['本单冻结','平台已扣','平台已退','原差价','已冲回差价','一级净差价'].map(k=>sale[k]),
      [0,13,approved?13:0,2,approved?2:0,approved?0:2].map(dollar));
    const funds=p===a?await readParentWallet(p):await readRow(panel(p,'一级预存款'),'Demo Distributor');
    assert.deepEqual(['可用','冻结','账面余额'].map(k=>funds[k]),[available,0,available].map(dollar));
  }
}

async function verifyLinks({a,b,finance},no,initial,{charge,credit,receipt,repay}){
  await go(a,'My Portal');
  await a.locator('.metric-grid [data-portal-view=wallet]').click();
  const detail=a.locator('[data-portal-detail]');
  await detail.locator('[data-wallet-scope=all]').click();
  assert.deepEqual(await detail.locator('.portal-money-summary b').allTextContents(),[initial+13,0,initial+13].map(dollar));
  const row=detail.locator('tbody tr').filter({has:a.getByText('退款退回预存款',{exact:true})})
    .filter({has:a.getByRole('button',{name:no,exact:true})});
  assert.equal(await row.count(),1);
  const values=await row.locator('.portal-cell-value').allTextContents();
  assert.equal(values[2],'$13.00');assert(values[6].includes(credit.id) && values[6].includes(charge.id));
  await row.getByRole('button',{name:no}).click();
  const dialog=a.getByRole('dialog',{name:no});
  const section=name=>dialog.locator('section').filter({has:a.getByRole('heading',{name,exact:true})});
  assert.match(await dialog.innerText(),/已取消/);
  assert.deepEqual(await section('本单一级预存款').locator('b').allTextContents(),[10,3,0,13,13].map(dollar));
  const retail=section('原单全部收退款');
  assert.deepEqual(await retail.locator('b').allTextContents(),[15,15,0].map(dollar));
  const refund=retail.locator('tbody tr').filter({has:a.getByText(repay.reference,{exact:true})});
  assert((await refund.innerText()).includes(receipt.reference));

  for(const [page,entry,label,source] of [[b,repay,'一级退给二级',receipt.reference],
    [finance,credit,'退回预存款',charge.id],[finance,repay,'一级退给二级',receipt.reference]]){
    const journal=panel(page,'预存款与收退款流水');
    const line=journal.locator('tbody tr').filter({has:page.getByRole('button',{name:no,exact:true})})
      .filter({has:page.getByRole('cell',{name:label,exact:true})});
    assert.equal(await line.count(),1);
    const text=await line.innerText();
    for(const v of [entry.reference||entry.id,source,dollar(entry.amount/100)])assert(text.includes(v),v);
    await checkRefundedOrder(page,line,no,page===finance);
  }
}

async function checkRefundedOrder(page,line,no,staff){
  await line.getByRole('button',{name:no,exact:true}).click();
  const drawer=page.locator('#drawer-content');
  await drawer.getByText('二级乙',{exact:true}).first().waitFor();
  const text=await drawer.innerText();
  assert.match(text,/已取消/);assert.match(text,/一级已退给二级\s*\$15\.00/);
  assert.match(text,/一级待退给二级\s*\$0\.00/);
  if(staff)assert.match(text,/平台已退回一级预存款\s*\$13\.00/);
  assert((await page.locator('#drawer-title').innerText()).includes(no));
  await page.locator('#close-drawer').click();
}

async function acceptCancellation(origin,password,childPassword,no,initial){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function login(user,pwd){
    const p=await browser.newPage({locale:'zh-CN'});
    assert((await p.request.post(origin+'/api/login',{data:{username:user,password:pwd}})).ok());
    p.setDefaultTimeout(10000);await p.goto(origin);return p;
  }
  try{
    const roles=[['distributor',password],['channel.child.b',childPassword],['finance',password],['operations',password]];
    const [a,b,finance,ops]=await Promise.all(roles.map(args=>login(...args)));
    const [parent,child,read,operator]=await Promise.all(roles.map(args=>signIn(origin,...args)));
    const pages={a,b,finance};
    const before=await read('channels');
    const sale=before.walletSales.find(s=>s.orderNo===no);
    assert.deepEqual([sale.child,sale.stage,sale.fulfillmentStatus],['二级乙','charged','待发货']);
    const own=entries=>entries.filter(e=>e.orderNo===no);
    const [hold,receipt,charge]=own(before.walletEntries);
    assert.deepEqual(own(before.walletEntries).map(e=>[e.kind,e.amount]),[['hold',1300],['receipt',1500],['charge',1300]]);
    assert.notEqual(receipt.retailMethod,'balance');assert.equal(charge.sourceId,hold.id);
    const childWallet=(await child('channels')).childWallets;
    await checkPages(pages,no,initial,0);

    const actions='orders/'+no+'/actions/',reason='乙申请发货前整单取消',note='已核实供应商尚未发货，同意取消';
    await go(b,'我的订单');await b.locator('[data-request-cancel="'+no+'"]').click();
    assert.match(await b.locator('#drawer-content').innerText(),/一级应退给二级\s*\$15\.00/);
    await b.locator('#cancel-request-reason').fill(reason);
    await write(b,b.locator('[data-submit-cancel-request="'+no+'"]'),'/request_cancel');
    await child(actions+'request_cancel',{reason},409);
    assert.deepEqual((await read('channels')).walletEntries,before.walletEntries);
    await checkPages(pages,no,initial,1);

    await go(ops,'订单管理');await ops.locator('[data-review-cancel="'+no+'"]').click();
    const review=await ops.locator('#drawer-content').innerText();
    assert.match(review,/平台将退回一级预存款\s*\$13\.00/);assert.match(review,/一级应退给二级\s*\$15\.00/);
    await ops.locator('#cancel-review-note').fill(note);
    await write(ops,ops.locator('[data-cancel-decision=approve]'),'/decide_cancel');
    const approved=await read('channels'),credit=approved.walletEntries.at(-1);
    assert.deepEqual(approved.walletEntries.slice(0,-1),before.walletEntries);
    assert.deepEqual([credit.kind,credit.orderNo,credit.sourceId,credit.amount,credit.availableAfter,credit.frozenAfter],['credit',no,charge.id,1300,(initial+13)*100,0]);
    await operator(actions+'decide_cancel',{approved:true,note},409);
    assert.deepEqual((await read('channels')).walletEntries,approved.walletEntries);
    await checkPages(pages,no,initial,2);

    await go(a,'渠道收益');
    await a.locator('[data-earnings-card=refund]').click();
    await a.locator('[data-earnings-work-order="'+no+'"]').click();
    const form=a.locator('form[data-channel-action=parent_refund]').filter({has:a.locator('input[name=id][value="'+credit.refundId+'"]')});
    const reference='UAT-'+no+'-B-REFUND',voucher='TEST-RET-'+no;
    assert.equal(await form.locator('[name=amount]').inputValue(),'15.00');
    for(const [k,v] of Object.entries({reference,voucher}))await form.locator('[name='+k+']').fill(v);
    const submission=a.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/api/channels');
    await write(a,form.getByRole('button'),'/channels');
    const body=(await submission).postDataJSON(),posted=await read('channels'),repay=posted.walletEntries.at(-1);
    assert.deepEqual(posted.walletEntries.slice(0,-1),approved.walletEntries);
    assert.deepEqual([repay.kind,repay.orderNo,repay.amount,repay.sourceId,repay.refundId,repay.reference],
      ['repay',no,1500,receipt.id,credit.refundId,reference]);
    await parent('channels',body,200);
    await parent('channels',{...body,requestId:randomUUID()},409);
    const last=await read('channels');
    assert.deepEqual(last.walletEntries,posted.walletEntries);
    assert.deepEqual(last.refunds,posted.refunds);
    assert.equal(own(last.refunds).length,1);assert.equal(own(last.refunds)[0].status,'已退款');
    const childData=await child('channels');
    assert.deepEqual(childData.childWallets,childWallet);
    assert.deepEqual(own(childData.walletEntries).map(e=>[e.kind,e.amount,e.originalPaymentReference]),
      [['receipt',1500,undefined],['repay',1500,receipt.reference]]);
    assert.equal(own(childData.walletEntries).some(e=>e.sourceId||e.parentId),false);
    // These journals were opened when the retail refund was still outstanding.
    for(const p of [b,finance]){
      const oldRow=panel(p,'预存款与收退款流水').locator('tbody tr')
        .filter({has:p.getByRole('cell',{name:receipt.reference,exact:true})});
      await checkRefundedOrder(p,oldRow,no,p===finance);
    }
    const record=(await read('finance/records')).records.find(r=>r.orderNo===no);
    assert.deepEqual([record.settled,record.afterSaleRefund,record.cashReceived,record.productCost],[13,13,0,0]);
    await checkPages(pages,no,initial,3);
    await verifyLinks(pages,no,initial,{charge,credit,receipt,repay});
    console.log('PASS before-shipment cancellation',JSON.stringify({no,available:[initial,initial+13],frozen:0,
      charge:charge.id,credit:credit.id,receipt:receipt.reference,repay:repay.reference,refund:credit.refundId,margin:[2,0]}));
  }finally{await browser.close();}
}
module.exports={acceptCancellation};
