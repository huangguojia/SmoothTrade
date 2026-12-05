const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,signIn}=require('../helpers/local-site.cjs');
const {seedManagedPriceAccounts}=require('./managed-child-prices.cjs');
const {go,write,readRow,dollar}=require('./workspace-helpers.cjs');

async function acceptPricePriority(origin,password,logins={}){
  const sku='CH-B',category='外部货盘',accounts=['channel.child','channel.child.b'];
  const [seller,admin]=await Promise.all(['distributor','admin'].map(name=>signIn(origin,name,password)));
  const before=await seller('channels'),originalOrders=(await admin('state')).state.orders;
  const [jia,yi]=accounts.map(account=>before.links.find(link=>link.account===account));
  assert(jia && yi && jia.parentId===yi.parentId,'甲乙须属于同一个 A');
  for(const link of [jia,yi])assert(before.sales.some(s=>s.childId===link.childId && s.items.some(i=>i.sku===sku)),link.account+' 须有 CH-B 历史订单');
  const isJiaRule=r=>r.childId===jia.childId && r.parentId===jia.parentId && r.currency==='USD' &&
    ((r.scope==='category' && r.key===category) || (r.scope==='sku' && r.key===sku));
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function open(account){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:880}});
    page.setDefaultTimeout(10000);
    assert((await page.request.post(origin+'/api/login',{data:{username:account,password:logins[account]||password}})).ok(),account);
    await page.goto(origin);
    return page;
  }
  try{
    const [parent,manager,...buyers]=await Promise.all(['distributor','admin',...accounts].map(open));
    const drawer=parent.locator('#action-drawer.show [data-managed-price-editor]');
    async function edit(scope){
      await go(parent,'管理下级');
      const accountRow=parent.locator('[data-managed-list] tr').filter({has:parent.getByText(jia.account,{exact:true})});
      await accountRow.getByRole('button',{name:'定价',exact:true}).click();
      const panel=parent.locator('[data-managed-detail] section.panel').filter({
        has:parent.getByRole('heading',{name:scope==='sku'?'SKU 定价':'品类定价',exact:true})});
      await panel.getByRole('row').filter({has:parent.getByText(scope==='sku'?sku:category,{exact:true})}).locator('[data-edit-price]').click();
      await drawer.getByText(jia.account,{exact:true}).waitFor();
      return drawer.locator('form').first();
    }
    async function save(form){
      await write(parent,form.getByRole('button',{name:'保存定价'}),'/channels');
      await drawer.waitFor({state:'hidden'});
    }
    async function changeBase(value){
      await go(manager,'专属价格');
      await manager.locator('#admin-distributor-select').selectOption(jia.parent);
      await manager.locator('[data-edit-admin-price="CH-B"]').click();
      await manager.locator('#admin-special-price').fill(String(value));
      await manager.locator('#admin-price-reason').fill('验收 CH-B 基价与甲乙加价规则');
      await write(manager,manager.locator('[data-save-admin-price="CH-B"]'),'/pricing');
      await manager.locator('#action-drawer.show').waitFor({state:'hidden'});
    }
    async function checkStage(label,base,prices,categoryRule,skuOverride=false){
      await go(parent,'下级价格总览');
      const filters=parent.locator('.child-price-filters');
      await filters.getByLabel('品类',{exact:true}).selectOption(category);
      await filters.getByLabel('搜索 SKU').fill(sku);
      for(const [i,buyer] of buyers.entries()){
        const row=parent.locator('[data-price-comparison]').getByRole('row').filter({has:parent.getByText(accounts[i],{exact:true})})
          .filter({has:parent.getByRole('cell',{name:sku,exact:true})});
        await row.waitFor();
        const cells=await row.locator('.portal-cell-value').allTextContents();
        const source=i===0 && skuOverride?'SKU 单独定价':'沿用品类加价';
        const markup=i===1?'+$5.00':skuOverride?'+$4.00':categoryRule;
        assert.deepEqual(cells.slice(4,7),[dollar(base),dollar(prices[i]),source+markup],label+' '+accounts[i]);
        await go(buyer,'商品与价格');
        assert.equal((await readRow(buyer.locator('.product-catalog-panel table'),sku))['我的分销价'],dollar(prices[i]),label);
      }
      const current=await seller('channels');
      assert.deepEqual(current.rules.filter(r=>!isJiaRule(r)),before.rules.filter(r=>!isJiaRule(r)),label+' 其他规则');
      const rules=current.rules.filter(isJiaRule);
      assert.deepEqual(rules.filter(r=>r.scope==='sku').map(r=>[r.add,r.rate]),skuOverride?[[4,undefined]]:[]);
      assert.deepEqual(rules.filter(r=>r.scope==='category').map(r=>[r.add,r.rate]),categoryRule==='+30%'?[[undefined,30]]:[[2,undefined]]);
      for(const key of ['sales','walletSales','walletEntries','childWallets','refunds'])assert.deepEqual(current[key],before[key],label+' '+key);
      assert.deepEqual((await admin('state')).state.orders,originalOrders,label+' 原单');
      console.log(label+'：A '+dollar(base)+'，甲 '+dollar(prices[0])+'，乙 '+dollar(prices[1]));
    }
    await checkStage('原价',10,[12,15],'+$2.00');
    const catForm=await edit('category');
    await catForm.getByLabel('定价方式').selectOption('percent');
    await catForm.locator('[name=rate]').fill('30');
    await save(catForm);
    await checkStage('甲外部货盘加 30%',10,[13,15],'+30%');
    const skuForm=await edit('sku');
    await skuForm.getByLabel('定价方式').selectOption('fixed');
    await skuForm.locator('[name=unitPrice]').fill('14');
    assert.match(await skuForm.locator('output').innerText(),/每件加价 \+\$4\.00/);
    await save(skuForm);
    await checkStage('甲 CH-B 单独加 $4',10,[14,15],'+30%',true);

    // Retain the old inheritance preview while the administrator changes the base in another session.
    await edit('sku');
    const restore=drawer.locator('form').filter({has:parent.getByRole('button',{name:'恢复品类定价',exact:true})});
    assert.equal(await restore.locator('strong').innerText(),'$13.00');
    await changeBase(12);
    const [conflict]=await Promise.all([
      parent.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/channels')),
      restore.getByRole('button').click()
    ]);
    assert.equal(conflict.status(),409);
    await restore.getByText(/一级采购价已变更/).waitFor();
    await checkStage('基价上调，旧预览提交被拒绝',12,[16,17],'+30%',true);

    await edit('sku');
    assert.equal(await restore.locator('strong').innerText(),'$15.60');
    await write(parent,restore.getByRole('button'),'/channels');
    await drawer.waitFor({state:'hidden'});
    await checkStage('甲恢复品类定价',12,[15.6,17],'+30%');
    await changeBase(8);
    await checkStage('恢复后基价下调',8,[10.4,13],'+30%');
    for(const [i,child] of [jia,yi].entries()){
      const buyer=buyers[i];
      for(const sale of before.sales.filter(s=>s.childId===child.childId && s.items.some(item=>item.sku===sku))){
        await go(buyer,'我的订单');
        await buyer.locator('#date-mode').selectOption('all');
        await buyer.locator('[data-order-detail="'+sale.orderNo+'"]').click();
        const line=buyer.locator('#order-detail-rows [data-order-sku-row]').filter({has:buyer.getByText(sku,{exact:true})});
        const item=sale.items.find(item=>item.sku===sku);
        const cells=await line.locator(':scope > span').allInnerTexts();
        assert.deepEqual(cells.slice(1),[dollar(item.price),String(item.qty),dollar(item.price*item.qty)],sale.orderNo);
      }
    }
    console.log('原有渠道订单 '+before.sales.length+' 笔，甲 '+before.sales.filter(s=>s.childId===jia.childId).length+
      ' 笔，乙 '+before.sales.filter(s=>s.childId===yi.childId).length+' 笔');
  }finally{await browser.close();}
}

module.exports={acceptPricePriority};
if(require.main===module)runLocalSite(async(origin,password)=>{
  const {b,finance,post,parentId,draft}=await seedManagedPriceAccounts(origin,password);
  await post(finance,'topup',{parentId,amount:50,reference:'PRIORITY-50',voucher:'V-50'});
  const yi=await signIn(origin,'channel.child.b',password);
  for(const buyer of [b,yi])await buyer('orders/actions/create',{requestId:randomUUID(),
    order:{...draft,referenceNo:randomUUID(),items:[{sku:'CH-B',qty:1}]}});
  await acceptPricePriority(origin,password);
}).catch(e=>{console.error(e);process.exitCode=1;});
