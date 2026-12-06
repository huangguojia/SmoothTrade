const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {go,readRow,dollar}=require('./workspace-helpers.cjs');
const {returnForm,submitForm}=require('./channel-balance-reorder.cjs');
const {readParentStatement,readParentWallet,checkParentRefundJournal}=require('./parent-earnings-helpers.cjs');

const panel=(p,name)=>p.locator('section.panel').filter({has:p.getByRole('heading',{name,exact:true})});
const own=(rows,no)=>rows.filter(row=>row.orderNo===no);

async function openOriginal(p,no,reference){
  await panel(p,'售后退款记录').locator('tbody tr').filter({has:p.getByRole('cell',{name:reference,exact:true})})
    .getByRole('button',{name:no,exact:true}).click();
  await p.locator('#action-drawer.show #drawer-title').filter({hasText:no}).waitFor();
  return p.locator('#drawer-content');
}

async function checkPages({a,b,f},no,refunds,opening,staged){
  const n=refunds.length;
  for(const [p,menu] of [[a,'渠道收益'],[b,'订单售后'],[f,'渠道收益结算']]){
    if(p===a){
      const sale=await readParentStatement(p,no),wallet=await readParentWallet(p);
      assert.deepEqual(['一级已收','已退二级','待退二级','平台已扣','平台已退','原差价','已冲回差价','一级净差价'].map(k=>sale[k]),
        [39,12*n,0,33,10*n,6,2*n,6-2*n].map(dollar));
      assert.deepEqual([wallet['可用'],wallet['冻结']],[dollar(opening+(n-1)*10),'$0.00']);
      const drawer=await checkParentRefundJournal(p,no,refunds,staged.receipt,staged.charge);
      const summary=drawer.locator('section').filter({has:p.getByRole('heading',{name:'原单全部收退款',exact:true})});
      assert.deepEqual(await summary.locator('.portal-money-summary b').allTextContents(),[39,39,12*n,0,39-12*n].map(dollar));
      await p.locator('#close-drawer').click();
      continue;
    }
    await go(p,menu);
    const sales=await readRow(panel(p,'二级收退款与订单对账'),no);
    assert.deepEqual(['一级已收','已退二级','待退二级'].map(k=>sales[k]),[39,12*n,0].map(dollar));
    if(p!==b){
      assert.deepEqual(['平台已扣','平台已退','原差价','已冲回差价','一级净差价'].map(k=>sales[k]),
        [33,10*n,6,n*2,6-n*2].map(dollar));
      const wallet=await readRow(panel(p,'一级预存款'),'Demo Distributor');
      assert.equal(wallet['可用'],dollar(opening+(n-1)*10));assert.equal(wallet['冻结'],'$0.00');
    }
    const list=panel(p,'售后退款记录');
    assert.equal(await list.getByRole('button',{name:no,exact:true}).count(),n);
    const journal=panel(p,'预存款与收退款流水');
    for(const r of refunds){
      const record=await readRow(list,r.reference);
      assert.deepEqual([record['系统订单号'],record['退款项目'],record['售后单号'],record['状态']],[no,'CH-A × 1',r.id,'已退款']);
      const entry=await readRow(journal,r.reference);
      assert.equal(entry['金额'],'$12.00');assert((entry['原支付流水']||entry['关联流水']).includes(staged.receipt.reference));
    }
    const drawer=await openOriginal(p,no,refunds.at(-1).reference);
    if(p===f){
      await drawer.getByText('本单预存款与收退款流水',{exact:true}).click();
      const table=drawer.locator('details[open] table');await table.waitFor();
      assert.equal(await table.locator('tbody tr').count(),3+n*2);
      for(const r of refunds){
        const credit=await readRow(table,r.creditId),repay=await readRow(table,r.reference);
        assert.deepEqual([credit['售后单号'],credit['金额 (USD)'],repay['售后单号'],repay['金额 (USD)']],[r.id,'$10.00',r.id,'$12.00']);
        assert(credit['关联流水'].includes(staged.charge.id));assert(repay['关联流水'].includes(staged.receipt.reference));
      }
    }else{
      const text=await drawer.innerText();
      for(const r of refunds)assert(text.includes(r.reference),r.reference);
    }
    await p.locator('#close-drawer').click();
  }
}

async function acceptRemainingReturns(origin,password,childPassword,no,opening){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    const buyer='channel.child.c';
    const login=async username=>{
      const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
      assert((await p.request.post(origin+'/api/login',{data:{username,password:username===buyer?childPassword:password}})).ok());
      await p.goto(origin);p.setDefaultTimeout(10000);return p;
    };
    const [a,b,f,ops,stale,watch]=await Promise.all(['distributor',buyer,'finance','operations',buyer,'finance'].map(login));
    const [parent,child,finance,operator]=await Promise.all(['distributor',buyer,'finance','operations'].map(u=>signIn(origin,u,u===buyer?childPassword:password)));
    const initial=await finance('channels'),sale=own(initial.walletSales,no)[0],entries=own(initial.walletEntries,no);
    assert.deepEqual([sale.child,sale.fulfillmentStatus,sale.items.map(i=>[i.sku,i.qty]),sale.fees],['二级丙','已签收',[['CH-A',3]],300]);
    const staged={receipt:entries.find(e=>e.kind==='receipt'),charge:entries.find(e=>e.kind==='charge')};
    assert.equal(staged.receipt.retailMethod,'balance');
    const wallet=d=>d.childWallets.find(w=>w.childId===sale.childId);
    const openingRefunds=own(initial.refunds,no);
    assert.equal(openingRefunds.length,1);assert.equal(openingRefunds[0].status,'已退款');
    const verify=async(n,status)=>{
      const views=await Promise.all([finance,parent,child].map(api=>api('channels')));
      for(const [i,d] of views.entries()){
        const s=own(d.walletSales,no)[0];
        assert.deepEqual([s.status,s.received,s.refunded,s.outstanding,wallet(d).available],[status,3900,n*1200,0,2100+n*1200]);
        if(i===2)continue;
        const w=d.wallets.find(w=>w.parentId===sale.parentId);
        assert.deepEqual([w.available,w.frozen,s.charged,s.credits,s.net,s.fees],[(opening+(n-1)*10)*100,0,3300,n*1000,600-n*200,300]);
      }
      return views[0];
    };
    await verify(1,'退款已登记');
    await go(watch,'渠道收益结算');const drawer=await openOriginal(watch,no,openingRefunds[0].reference);
    const detail=drawer.locator('details').filter({has:watch.getByText('本单预存款与收退款流水',{exact:true})});
    const toggle=detail.locator('summary'),table=detail.locator('table');
    await toggle.click();await table.waitFor();assert.equal(await table.locator('tbody tr').count(),5);
    let previous=initial;
    const applications=[];
    for(const n of [2,3]){
      const prior=own(previous.refunds,no);
      const [form,staleForm]=await Promise.all([b,stale].map(p=>returnForm(p,no,4-n)));
      assert.equal(await form.locator('[name=expectedLastRefund]').inputValue(),prior.at(-1).id);
      const request=await submitForm(b,form);assert.equal(request.status,200);
      applications.push(request.body);
      const pending=await verify(n-1,'退款审核中');
      assert.deepEqual(pending.walletEntries,previous.walletEntries);
      assert.deepEqual(pending.refunds.slice(0,-1),previous.refunds);
      const r=pending.refunds.at(-1);
      assert.deepEqual([r.orderNo,r.sku,r.kind,r.qty,r.amount,r.credit,r.reversal,r.status],[no,'CH-A','goods',1,1200,1000,200,'待运营审核']);
      await go(ops,'订单管理');await ops.locator('[data-channel-review]').click();
      const approve=ops.locator('form[data-channel-action=approve_refund]').filter({has:ops.locator('[name=id][value="'+r.id+'"]')});
      const approval=await submitForm(ops,approve);assert.equal(approval.status,200);
      await operator('channels',approval.body,200);
      await operator('channels',{...approval.body,requestId:randomUUID()},409);
      const denied=await submitForm(stale,staleForm);
      assert.equal(denied.status,409);assert.match(denied.result.error,/售后记录已更新/);
      const legacy={...request.body,requestId:randomUUID()};
      delete legacy.expectedLastRefund;
      await child('channels',legacy,409);
      for(const body of applications)await child('channels',body,200);
      const posted=await verify(n,'退款已登记'),refunds=own(posted.refunds,no);
      assert.deepEqual(posted.refunds.slice(0,-1),previous.refunds);
      assert.equal(refunds.length,n);assert.equal(refunds.at(-1).kind,'goods');assert.equal(refunds.at(-1).status,'已退款');
      assert.deepEqual(posted.walletEntries.slice(0,-2),previous.walletEntries);
      const [credit,repay]=posted.walletEntries.slice(-2);
      assert.deepEqual([credit.kind,credit.sourceId,credit.amount,credit.orderNo,credit.refundId],['credit',staged.charge.id,1000,no,r.id]);
      assert.deepEqual([repay.kind,repay.sourceId,repay.amount,repay.orderNo,repay.refundId],['repay',staged.receipt.id,1200,no,r.id]);
      assert.equal(refunds.at(-1).reference,repay.reference);assert.equal(refunds.at(-1).creditId,credit.id);
      assert.deepEqual(wallet(posted).entries.slice(0,-1),wallet(previous).entries);
      assert.equal(new Set(refunds.map(row=>row.reference)).size,n);
      const record=(await finance('finance/records')).records.find(row=>row.orderNo===no);
      assert.deepEqual([record.operation,record.logisticsCharge,record.settled,record.afterSaleRefund],[3,0,33,n*10]);
      // Keep the same finance drawer open throughout both approvals and re-open its journal.
      await toggle.click();await table.waitFor({state:'hidden'});await toggle.click();
      await detail.getByRole('cell',{name:repay.reference,exact:true}).waitFor();
      assert.equal(await table.locator('tbody tr').count(),3+n*2);
      await checkPages({a,b,f},no,refunds,opening,staged);
      previous=posted;
    }
    await go(b,'我的订单');await b.locator('[data-channel-order="'+no+'"]').click();
    const eligible=panel(b,no);await eligible.waitFor();
    assert.match(await eligible.innerText(),/商品已退 \$36\.00 · 剩余可退订单费用 \$3\.00/);
    assert.equal(await eligible.locator('form:has([name=kind][value=goods])').count(),0);
    assert.equal(await eligible.locator('form:has([name=kind][value=fee]) [name=amount]').getAttribute('max'),'3');
    const excess=await child('channels',{...applications.at(-1),requestId:randomUUID(),expectedLastRefund:previous.refunds.at(-1).id},422);
    assert.match(excess.error,/超过该 SKU 可退数量/);
    const final=await finance('channels');
    for(const field of ['walletEntries','wallets','childWallets','refunds'])assert.deepEqual(final[field],previous[field]);
    console.log('PASS all three item refunds',JSON.stringify({order:no,child:[33,45,57],parent:[opening,opening+10,opening+20],
      margins:[4,2,0],retainedFee:3,refunds:own(final.refunds,no).map(({id,reference,creditId})=>({id,reference,creditId}))}));
  }finally{await browser.close();}
}
module.exports={acceptRemainingReturns};
