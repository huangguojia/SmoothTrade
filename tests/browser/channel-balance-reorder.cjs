const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {signIn}=require('../helpers/local-site.cjs');
const {go,write,readRow,dollar}=require('./workspace-helpers.cjs');
const {readParentStatement,checkParentRefundJournal}=require('./parent-earnings-helpers.cjs');

const panel=(p,name)=>p.locator('section.panel').filter({has:p.getByRole('heading',{name,exact:true})});
const forOrder=(rows,no)=>rows.filter(r=>r.orderNo===no);

async function placeOrder(b,ref){
  await go(b,'创建与导入订单');await b.locator('[data-single-order]').first().click();
  for(const [k,v] of Object.entries({reference:ref,recipient:'二级丙余额复购验收',address1:'1 Test Road',city:'City',state:'CA',postal:'90001'}))
    await b.locator('#single-'+k).fill(v);
  const line=b.locator('#single-order-items [data-order-line]');
  await line.locator('.single-category').selectOption('国内货盘');
  await line.locator('.single-sku').fill('CH-A');await line.locator('[data-pick-single-sku]').click();
  await line.locator('.single-qty').fill('3');
  await b.locator('#single-retail-method').selectOption('balance');
  assert.match(await b.locator('#single-order-summary').innerText(),/39\.00.*充值余额/);
  b.once('dialog',d=>d.accept());
  const order=await write(b,b.locator('[data-submit-single-order]'),'/actions/create');
  assert.equal(order.orderNos.length,1);
  return order.orderNos[0];
}

async function shipOrder(supplier,no){
  await go(supplier,'订单管理');
  const row=supplier.locator('.supplier-orders-table tr').filter({hasText:no});
  await row.locator('[data-supplier-task]').click();
  await supplier.locator('#unified-carrier').selectOption({label:'UPS'});
  await supplier.locator('#unified-tracking').fill('UAT-'+no);
  await write(supplier,supplier.locator('[data-unified-submit="ship"]'),'/action');
}

async function returnForm(p,no,left=3){
  await go(p,'我的订单');await p.locator('[data-channel-order="'+no+'"]').click();
  const form=p.locator('form[data-channel-action=refund]').filter({has:p.locator('[name=kind][value=goods]')})
    .filter({has:p.locator('[name=orderNo][value="'+no+'"]')});
  await form.locator('[name=sku]').selectOption('CH-A');
  assert.equal(await form.locator('option:checked').innerText(),'CH-A · 可退 '+left+' 件');
  await form.locator('[name=qty]').fill('1');await form.locator('[name=reason]').fill('签收后退一件 CH-A');
  return form;
}

async function submitForm(p,form){
  const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/channels'),
    form.getByRole('button').click()]);
  return {status:res.status(),body:res.request().postDataJSON(),result:await res.json()};
}

async function checkTraces(pages,no,oldNo,current,previous){
  const {a,b,finance}=pages;
  for(const [p,menu] of [[a,'渠道收益'],[b,'订单售后'],[finance,'渠道收益结算']]){
    if(p===a){
      for(const [number,flows,retail,platform,margin] of [[no,current,12,10,4],[oldNo,previous,39,33,0]]){
        const sale=await readParentStatement(p,number);
        assert.deepEqual(['一级已收','已退二级','待退二级','平台已扣','平台已退','一级净差价'].map(k=>sale[k]),[39,retail,0,33,platform,margin].map(dollar));
        const refund={id:flows.credit.refundId,creditId:flows.credit.id,credit:flows.credit.amount,amount:flows.repay.amount,
          reference:flows.repay.reference,kind:number===no?'goods':'cancel',sku:'CH-A',qty:1};
        const drawer=await checkParentRefundJournal(p,number,[refund],flows.receipt,flows.charge);
        const text=await drawer.innerText();
        assert(text.includes(number===no?'已签收':'已取消'));
        assert(!text.includes((number===no?previous:current).repay.reference));
        await p.locator('#close-drawer').click();
      }
      continue;
    }
    await go(p,menu);
    const journal=panel(p,'预存款与收退款流水'),sales=panel(p,'二级收退款与订单对账'),refunds=panel(p,'售后退款记录');
    for(const [number,flows,retail,platform,margin] of [[no,current,12,10,4],[oldNo,previous,39,33,0]]){
      const sale=await readRow(sales,number);
      assert.deepEqual(['一级已收','已退二级','待退二级'].map(k=>sale[k]),[39,retail,0].map(dollar));
      const line=await readRow(journal,flows.repay.reference);
      assert.equal(line['系统订单号'],number);assert.equal(line['金额'],dollar(retail));
      if(p===b)assert.equal(line['原支付流水'],flows.receipt.reference);
      else{
        assert(line['关联流水'].includes(flows.receipt.reference));
        const credit=await readRow(journal,flows.credit.id);
        assert.equal(credit['系统订单号'],number);assert.equal(credit['金额'],dollar(platform));
        assert(credit['关联流水'].includes(flows.charge.id));
        assert.deepEqual(['平台已扣','平台已退','一级净差价'].map(k=>sale[k]),[33,platform,margin].map(dollar));
      }
      const row=refunds.locator('tr').filter({hasText:flows.repay.reference});
      assert((await row.innerText()).includes(number===no?'CH-A × 1':'取消 / 驳回退款'));
      await row.getByRole('button',{name:number,exact:true}).click();
      const drawer=p.locator('#drawer-content');
      await p.locator('#action-drawer.show #drawer-title').filter({hasText:number}).waitFor();
      await drawer.getByText('二级丙',{exact:true}).first().waitFor();
      if(p===finance){
        await drawer.getByText('本单预存款与收退款流水',{exact:true}).click();
        const lines=drawer.locator('details[open]');
        const retailRow=await readRow(lines,flows.repay.reference);
        assert(retailRow['关联流水'].includes(flows.receipt.reference));
        assert((await readRow(lines,flows.credit.id))['关联流水'].includes(flows.charge.id));
        assert.equal(await lines.locator('tbody tr').count(),5);
      }
      const text=await drawer.innerText();
      assert(text.includes(number===no?'已签收':'已取消'));
      assert(text.includes(flows.repay.reference));assert(text.includes(flows.receipt.reference));
      assert(!text.includes((number===no?previous:current).repay.reference));
      await p.locator('#close-drawer').click();
    }
  }
  await go(b,'我的订单');
  const row=b.locator('tr').filter({has:b.locator('[data-order-detail="'+no+'"]')});
  assert((await row.innerText()).includes('余额已部分退回'));
  await row.locator('[data-channel-order]').click();
  const next=b.locator('form[data-channel-action=refund]').filter({has:b.locator('[name=kind][value=goods]')})
    .filter({has:b.locator('[name=orderNo][value="'+no+'"]')});
  assert.match(await next.locator('option:checked').innerText(),/可退 2 件/);
  assert.equal(await next.locator('[name=expectedLastRefund]').inputValue(),current.repay.refundId);
}

function orderFlows(data,no){
  return Object.fromEntries(forOrder(data.walletEntries,no).map(e=>[e.kind,e]));
}
function oldSnapshot(data,no){
  // A platform credit can later fund a new hold. Its recorded amount, original charge and refund must remain immutable.
  return {sale:forOrder(data.walletSales,no),refunds:forOrder(data.refunds,no),
    entries:forOrder(data.walletEntries,no).map(({fundingUses,...e})=>e)};
}

async function acceptBalanceReorder(origin,password,childPassword,oldNo,opening){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    const buyer='channel.child.c',accounts=['distributor',buyer,'finance','operations','sup.channel.0',buyer,'operations'];
    const login=async name=>{
      const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
      assert((await p.request.post(origin+'/api/login',{data:{username:name,password:name===buyer?childPassword:password}})).ok());
      await p.goto(origin);p.setDefaultTimeout(10000);return p;
    };
    const [a,b,finance,ops,supplier,staleB,otherOps]=await Promise.all(accounts.map(login));
    const [parentRead,childRead,financeRead]=await Promise.all(accounts.slice(0,3).map(n=>signIn(origin,n,n===buyer?childPassword:password)));
    const before=await financeRead('channels'),old=oldSnapshot(before,oldNo),previous=orderFlows(before,oldNo);
    const {child,childId,parentId}=old.sale[0];
    assert.deepEqual([child,old.sale[0].status,previous.repay.amount,previous.credit.amount],['二级丙','已取消',3900,3300]);
    const childWallet=d=>d.childWallets.find(w=>w.childId===childId);
    assert.equal(childWallet(before).available,6000);
    assert.deepEqual(before.wallets.filter(w=>w.parentId===parentId).map(w=>[w.available,w.frozen]),[[opening*100,0]]);
    const ref='UAT-C-REPURCHASE-'+oldNo;
    assert(!(await childRead('state')).state.orders.some(o=>o.referenceNo===ref),'复购样单已存在，不能再次创建');
    const no=await placeOrder(b,ref);assert.notEqual(no,oldNo);
    const checkpoint=async(label,status,fulfillment,frozen,charged,returned)=>{
      const [f,account,buyerAccount]=await Promise.all([financeRead('channels'),parentRead('channels'),childRead('channels')]);
      const retail=returned?12:0,credit=returned?10:0;
      for(const d of [f,account,buyerAccount]){
        const s=forOrder(d.walletSales,no)[0],w=childWallet(d);
        assert.deepEqual([s.status,s.received,s.refunded,s.outstanding,w.available],[status,3900,retail*100,0,(21+retail)*100],label);
        assert.deepEqual(forOrder(w.entries,oldNo),forOrder(childWallet(before).entries,oldNo));
        if(d===buyerAccount)continue;
        const aw=d.wallets.find(w=>w.parentId===parentId);
        assert.deepEqual([aw.available,aw.frozen,s.reserved,s.charged,s.credits,s.net,s.fulfillmentStatus],
          [(opening-33+credit)*100,frozen*100,frozen*100,charged*100,credit*100,charged?(returned?400:600):0,fulfillment],label);
      }
      assert.deepEqual(oldSnapshot(f,oldNo),old);
      return f;
    };
    await checkpoint('下单','待审核扣款','待审核',33,0,false);
    await go(ops,'订单管理');await ops.locator('[data-review-order-open="'+no+'"]').click();
    await ops.locator('#review-supplier-routing [data-routing-items]').waitFor();
    await write(ops,ops.locator('[data-review-order="'+no+'"][data-decision=approve]'),'/review_order');
    await checkpoint('审核','已扣款','待发货',0,33,false);
    await shipOrder(supplier,no);
    await checkpoint('发货','已扣款','已发货',0,33,false);
    await go(ops,'订单管理');await write(ops,ops.locator('[data-confirm-delivery="'+no+'"]'),'/delivery');
    await checkpoint('签收','已扣款','已签收',0,33,false);
    const [form,stale]=await Promise.all([returnForm(b,no),returnForm(staleB,no)]);
    const request=await submitForm(b,form);assert.equal(request.status,200);
    await childRead('channels',request.body,200);
    const pending=await checkpoint('售后待审','退款审核中','已签收',0,33,false);
    const [refund]=forOrder(pending.refunds,no);assert.equal(forOrder(pending.refunds,no).length,1);
    assert.deepEqual([refund.sku,refund.qty,refund.amount,refund.credit,refund.reversal],['CH-A',1,1200,1000,200]);
    const approve=async p=>{
      await go(p,'订单管理');await p.locator('[data-channel-review]').click();
      return p.locator('form[data-channel-action=approve_refund]').filter({has:p.locator('[name=id][value="'+refund.id+'"]')});
    };
    const forms=await Promise.all([ops,otherOps].map(approve));
    const results=await Promise.all(forms.map((f,i)=>submitForm([ops,otherOps][i],f)));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const denied=await submitForm(staleB,stale);assert.equal(denied.status,409);assert.match(denied.result.error,/售后记录已更新/);
    await childRead('channels',request.body,200);
    await parentRead('channels',{action:'parent_refund',id:refund.id,amount:12,requestId:randomUUID(),reference:'REPLAY-'+no,voucher:'TEST'},409);
    const after=await checkpoint('售后已入账','退款已登记','已签收',0,33,true),current=orderFlows(after,no);
    assert.equal(forOrder(after.refunds,no).length,1);
    assert.deepEqual(forOrder(after.walletEntries,no).map(e=>[e.kind,e.amount]),[['hold',3300],['receipt',3900],['charge',3300],['credit',1000],['repay',1200]]);
    assert.deepEqual([current.credit.sourceId,current.repay.sourceId,current.repay.refundId,current.credit.refundId],[current.charge.id,current.receipt.id,refund.id,refund.id]);
    assert.equal(current.repay.retailMethod,'balance');assert.notEqual(current.repay.sourceId,previous.receipt.id);
    assert.deepEqual(childWallet(after).entries.slice(0,-2),childWallet(before).entries);
    assert.deepEqual(childWallet(after).entries.slice(-2).map(e=>[e.orderNo,e.balance]),[[no,2100],[no,3300]]);
    await checkTraces({a,b,finance},no,oldNo,current,previous);
    const record=(await financeRead('finance/records')).records.find(r=>r.orderNo===no);
    assert.deepEqual([record.settled,record.afterSaleRefund,record.cashReceived],[33,10,0]);
    console.log('PASS balance reorder',JSON.stringify({oldNo,no,child:[60,21,33],parent:[opening,opening-33,opening-23],
      receipt:current.receipt.reference,repay:current.repay.reference,charge:current.charge.id,credit:current.credit.id,refund:refund.id}));
    return no;
  }finally{await browser.close();}
}
module.exports={acceptBalanceReorder,returnForm,submitForm};
