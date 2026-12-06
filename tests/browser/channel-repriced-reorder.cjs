const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,signIn}=require('../helpers/local-site.cjs');
const {go,write,readRow,readWalletTotals,dollar}=require('./workspace-helpers.cjs');
const {seedManagedPriceAccounts}=require('./managed-child-prices.cjs');
const {checkThreeOrderEarnings}=require('./channel-earnings.cjs');

const sku='CH-B',category='外部货盘';
const panel=(page,title)=>page.locator('section.panel').filter({has:page.getByRole('heading',{name:title,exact:true})});

async function purchase(page,label,unitPrice){
  await go(page,'创建与导入订单');
  await page.locator('[data-single-order]').first().click();
  const fields={reference:label,recipient:label,address1:'1 Test Road',city:'City',state:'CA',postal:'90001'};
  for(const [key,value] of Object.entries(fields))await page.locator('#single-'+key).fill(value);
  const line=page.locator('#single-order-items [data-order-line]');
  await line.locator('.single-category').selectOption(category);
  await line.locator('.single-sku').fill(sku);
  await line.locator('[data-pick-single-sku]').click();
  await line.locator('.single-qty').fill('1');
  await page.locator('#single-retail-method').selectOption('balance');
  const summary=await page.locator('#single-order-summary').innerText();
  assert(summary.includes('支付 '+dollar(unitPrice+3)+'（商品 '+dollar(unitPrice)+' + 操作 $3.00 + 物流 $0.00）'),summary);
  const {orderNos}=await write(page,page.locator('[data-submit-single-order]'),'/actions/create');
  assert.equal(orderNos.length,1);
  return orderNos[0];
}

async function approveOrder(page,no){
  await go(page,'订单管理');
  await page.locator('[data-review-order-open="'+no+'"]').click();
  await write(page,page.locator('[data-review-order][data-decision=approve]'),'/review_order');
}

async function acceptRepricedReorder(origin,password,logins={}){
  const [seller,accountant,operator]=await Promise.all(['distributor','finance','operations'].map(name=>signIn(origin,name,password)));
  const before=await seller('channels');
  const [jia,yi]=['channel.child','channel.child.b'].map(account=>before.links.find(l=>l.account===account));
  assert.equal(jia.parentId,yi.parentId);
  const ruleFor=(child,scope,key)=>before.rules.find(r=>r.childId===child.childId && r.parentId===jia.parentId &&
    r.currency==='USD' && r.scope===scope && r.key===key);
  assert.equal(ruleFor(yi,'category',category).add,5);
  for(const child of [jia,yi])assert.equal(ruleFor(child,'sku',sku),undefined);
  const base=before.products.find(p=>p.sku===sku).base;
  assert.equal(base,10);
  await seller('channels',{action:'price',requestId:randomUUID(),childId:jia.childId,scope:'category',key:category,
    currency:'USD',expectedRule:ruleFor(jia,'category',category).add,rate:30});
  const walletOf=d=>d.wallets.find(w=>w.parentId===jia.parentId);
  const balanceOf=(d,child)=>d.childWallets.find(w=>w.childId===child.childId).available;
  const opening=walletOf(before),openingJia=balanceOf(before,jia),openingYi=balanceOf(before,yi);
  async function funds(label,availableChange,frozenChange,jiaChange,yiChange){
    for(const read of [seller,accountant]){
      const data=await read('channels'),w=walletOf(data);
      const available=opening.available+availableChange,frozen=opening.frozen+frozenChange;
      assert.deepEqual([w.available,w.frozen,w.balance,balanceOf(data,jia),balanceOf(data,yi)],
        [available,frozen,available+frozen,openingJia+jiaChange,openingYi+yiChange],label);
    }
    console.log(label+' · A 可用 / 冻结 '+[opening.available+availableChange,opening.frozen+frozenChange].map(n=>dollar(n/100)).join(' / '));
  }
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function open(account){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
    assert((await page.request.post(origin+'/api/login',{data:{username:account,password:logins[account]||password}})).ok(),account);
    page.on('dialog',d=>d.accept());
    await page.goto(origin);
    page.setDefaultTimeout(10000);
    return page;
  }
  try{
    const [a,b1,b2,admin,ops,finance]=await Promise.all(['distributor',jia.account,yi.account,'admin','operations','finance'].map(open));
    await funds('期初',0,0,0,0);
    const batch='CHB-'+randomUUID().slice(0,8);
    const first=await purchase(b1,batch+'-甲调价前',13);
    await funds('甲原单冻结',-1300,1300,-1600,0);
    const second=await purchase(b2,batch+'-乙固定加价',15);
    await funds('乙原单冻结',-2600,2600,-1600,-1800);
    await approveOrder(ops,first);
    await funds('甲审核扣款',-2600,1300,-1600,-1800);
    await approveOrder(ops,second);
    await funds('乙审核扣款',-2600,0,-1600,-1800);
    const charged=await accountant('channels');
    const yiSale=charged.walletSales.find(s=>s.orderNo===second);
    assert.deepEqual([yiSale.due,yiSale.charged,yiSale.gross,yiSale.net],[1800,1300,500,500]);
    const yiJournal=charged.walletEntries.filter(e=>e.orderNo===second);

    await go(admin,'专属价格');
    await admin.locator('#admin-distributor-select').selectOption(jia.parent);
    await admin.locator('[data-edit-admin-price="CH-B"]').click();
    await admin.locator('#admin-special-price').fill('12');
    await admin.locator('#admin-price-reason').fill('CH-B 调价后取消原单并复购验收');
    await write(admin,admin.locator('[data-save-admin-price="CH-B"]'),'/pricing');
    await funds('调整 A 采购价',-2600,0,-1600,-1800);
    for(const [buyer,price] of [[b1,15.60],[b2,17]]){
      await go(buyer,'商品与价格');
      assert.equal((await readRow(buyer.locator('.product-catalog-panel table'),sku))['我的分销价'],dollar(price));
    }
    await go(b1,'我的订单');
    await b1.locator('[data-request-cancel="'+first+'"]').click();
    assert.match(await b1.locator('#drawer-content').innerText(),/将退回二级充值余额\s*\$16\.00/);
    await b1.locator('#cancel-request-reason').fill('甲发货前取消原单');
    await write(b1,b1.locator('[data-submit-cancel-request="'+first+'"]'),'/request_cancel');
    await funds('甲取消待审核',-2600,0,-1600,-1800);
    await go(ops,'订单管理');
    await ops.locator('[data-review-cancel="'+first+'"]').click();
    const preview=await ops.locator('#drawer-content').innerText();
    assert.match(preview,/平台将退回一级预存款\s*\$13\.00/);
    assert.match(preview,/将退回二级充值余额\s*\$16\.00/);
    await ops.locator('#cancel-review-note').fill('尚未发货，同意整单取消');
    await write(ops,ops.locator('[data-cancel-decision=approve]'),'/decide_cancel');
    await operator('orders/'+first+'/actions/decide_cancel',{approved:true},409);
    await funds('甲原单退款',-1300,0,0,-1800);
    const replacement=await purchase(b1,batch+'-甲调价后重下',15.60);
    assert.equal(new Set([first,second,replacement]).size,3);
    await funds('甲新单冻结',-2800,1500,-1860,-1800);
    await approveOrder(ops,replacement);
    await funds('甲新单扣款',-2800,0,-1860,-1800);

    const results=[
      {no:first,child:b1,unit:13,base:10,due:16,cost:13,refund:16,credit:13,gross:3,net:0,status:'已取消'},
      {no:second,child:b2,unit:15,base:10,due:18,cost:13,refund:0,credit:0,gross:5,net:5,status:'已扣款'},
      {no:replacement,child:b1,unit:15.6,base:12,due:18.6,cost:15,refund:0,credit:0,gross:3.6,net:3.6,status:'已扣款'}
    ];
    await checkThreeOrderEarnings(a,{batch,first,second,replacement,jia,yi},await accountant('channels'));
    for(const [page,menu] of [[finance,'渠道收益结算'],[b1,'订单售后'],[b2,'订单售后']]){
      await go(page,menu);
      const table=panel(page,'二级收退款与订单对账');
      for(const order of results){
        if(page!==finance && page!==order.child){
          assert.equal(await table.getByText(order.no,{exact:true}).count(),0);
          continue;
        }
        const row=await readRow(table,order.no);
        assert.equal(row['状态'],order.status);
        assert.deepEqual(['二级应付','一级已收','已退二级','待退二级'].map(k=>row[k]),[order.due,order.due,order.refund,0].map(dollar));
        if(page===finance)assert.deepEqual(['本单冻结','平台已扣','平台已退','原差价','已冲回差价','一级净差价'].map(k=>row[k]),
          [0,order.cost,order.credit,order.gross,order.refund?order.gross:0,order.net].map(dollar));
      }
    }
    const wallet=await readRow(panel(finance,'一级预存款'),jia.parent);
    const endingAvailable=dollar((opening.available-2800)/100);
    assert.deepEqual([wallet['可用'],wallet['冻结'],wallet['账面余额']],
      [endingAvailable,dollar(opening.frozen/100),dollar((opening.balance-2800)/100)]);
    await go(a,'My Portal');
    const card=a.locator('.metric [data-portal-view=wallet]');
    assert.equal(await card.locator('strong').innerText(),endingAvailable);
    assert((await card.locator('small').innerText()).includes('已冻结 '+dollar(opening.frozen/100)));
    for(const [buyer,available] of [[b1,openingJia-1860],[b2,openingYi-1800]]){
      await go(buyer,'我的充值');
      const totals=await readWalletTotals(panel(buyer,'我的充值'));
      assert.equal(totals['可用余额'],dollar(available/100));
    }
    const final=await accountant('channels');
    const {records}=await accountant('finance/records');
    for(const order of results){
      const record=records.find(r=>r.orderNo===order.no);
      assert.deepEqual([record.settled,record.afterSaleRefund,record.cashReceived],[order.cost,order.credit,0],order.no);
      const sale=final.walletSales.find(s=>s.orderNo===order.no);
      assert.deepEqual(sale.items.map(i=>[i.sku,i.qty,i.base,i.price]),[[sku,1,order.base,order.unit]]);
      const entries=final.walletEntries.filter(e=>e.orderNo===order.no);
      const amounts=[['hold',order.cost],['receipt',order.due],['charge',order.cost]];
      if(order.refund)amounts.push(['credit',order.credit],['repay',order.refund]);
      assert.deepEqual(entries.map(e=>[e.kind,e.amount/100]),amounts);
      const [hold,receipt,charge,credit,repay]=entries;
      assert.equal(charge.sourceId,hold.id);
      if(credit){
        assert.equal(credit.sourceId,charge.id);
        assert.equal(repay.sourceId,receipt.id);
        assert.equal(repay.refundId,credit.refundId);
        assert.deepEqual(final.refunds.filter(r=>r.orderNo===order.no).map(r=>r.id),[credit.refundId]);
      }
      await go(order.child,'我的订单');
      await order.child.locator('[data-order-detail="'+order.no+'"]').click();
      const line=order.child.locator('#order-detail-rows [data-order-sku-row]').filter({has:order.child.getByText(sku,{exact:true})});
      assert.deepEqual((await line.locator(':scope > span').allInnerTexts()).slice(1),[dollar(order.unit),'1',dollar(order.unit)]);
      console.log(order.no,order.status,'应付 '+dollar(order.due),'已退 '+dollar(order.refund),'净差价 '+dollar(order.net));
    }
    assert.deepEqual(final.walletSales.find(s=>s.orderNo===second),yiSale);
    assert.deepEqual(final.walletEntries.filter(e=>e.orderNo===second),yiJournal);
    assert.deepEqual(final.walletSales.filter(s=>before.walletSales.some(old=>old.orderNo===s.orderNo)),before.walletSales);
  }finally{await browser.close();}
}

module.exports={acceptRepricedReorder};
if(require.main===module)runLocalSite(async(origin,password)=>{
  const {finance,post,parentId,a}=await seedManagedPriceAccounts(origin,password);
  await post(finance,'topup',{parentId,amount:66,reference:'REORDER-66',voucher:'V-66'});
  for(const child of (await a('channels')).links)await post(a,'child_topup',{childId:child.childId,amount:50});
  await acceptRepricedReorder(origin,password);
}).catch(e=>{console.error(e);process.exitCode=1;});
