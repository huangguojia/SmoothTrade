const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {runLocalSite}=require('../helpers/local-site.cjs');
const {run:completeSplitOrder}=require('../mixed-supplier-fulfillment-journey.test.cjs');
const {go,write,check}=require('./workspace-helpers.cjs');

async function verify(origin,password){
  const orderNo=await completeSplitOrder(origin,password);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function workspace(username,menu){
    const page=await browser.newPage();
    page.setDefaultTimeout(7000);
    const login=await page.request.post(origin+'/api/login',{data:{username,password}});
    assert.equal(login.status(),200);
    await page.goto(origin);
    await go(page,menu);
    return page;
  }
  try{
    const admin=await workspace('admin','分销商订单收费');
    await admin.getByText('平台按订单向分销商收取操作费和物流费。',{exact:false}).waitFor();
    await admin.locator('[data-edit-category-fees="乙类"]').click();
    check('乙类分销商收费',[await admin.locator('#category-operation').inputValue(),await admin.locator('#category-logistics').inputValue()],['1','10']);
    await admin.locator('#category-logistics').fill('11');
    await admin.locator('#category-fee-reason').fill('新订单费率');
    await write(admin,admin.getByRole('button',{name:'保存分销商订单收费'}),'/category-fees');
    await go(admin,'分销商订单收费');
    await admin.locator('[data-edit-category-fees="乙类"]').click();
    assert.equal(await admin.locator('#category-logistics').inputValue(),'11');
    await go(admin,'供应商管理');
    await admin.getByRole('button',{name:'供应商履约运费',exact:true}).click();
    await admin.locator('#shipping-rule-account').selectOption({label:'平台库存商'});
    const rate=admin.locator('[data-shipping-origin="国内发货"]');
    await admin.getByText('平台按发货地向该供应商支付履约运费。',{exact:false}).waitFor();
    check('自营供应商履约运费',[await rate.locator('input').inputValue(),await rate.locator('select').inputValue()],['4','USD']);
    await rate.locator('input').fill('6');
    await write(admin,rate.getByRole('button'),'/suppliers/shipping-rates');
    await go(admin,'供应商管理');
    await admin.locator('[data-shipping-rules]').click();
    await admin.locator('#shipping-rule-account').selectOption({label:'平台库存商'});
    assert.equal(Number(await rate.locator('input').inputValue()),6);
    await admin.locator('#shipping-rule-account').selectOption({label:'外部库存商'});
    const other=admin.locator('[data-shipping-origin="国外发货"]');
    check('外部供应商履约运费',[await other.locator('input').inputValue(),await other.locator('select').inputValue()],['3','USD']);
    await go(admin,'供应商管理');
    await admin.locator('[data-settlement-terms]').click();
    const terms = admin.locator('.settlement-term-card').filter({hasText:'外部库存商'});
    await terms.locator('[data-term-mode]').selectOption('monthly');
    await terms.locator('[data-term-payment-day]').fill('15');
    await write(admin,terms.locator('[data-term-save]'),'/supplier-settlements/terms');
    await go(admin,'供应商管理');
    await admin.locator('[data-settlement-terms]').click();
    assert.equal(await terms.locator('[data-term-mode]').inputValue(),'monthly');
    assert.equal(await terms.locator('[data-term-payment-day]').inputValue(),'15');

    const buyer=await workspace('distributor','我的订单');
    await buyer.locator('[data-order-detail="'+orderNo+'"]').click();
    const drawer=buyer.locator('#action-drawer.show');
    const amounts=[];
    for(const label of ['商品金额','操作费','物流费']){
      const row=drawer.locator('.formula-row').filter({has:buyer.getByText(label,{exact:true})});
      amounts.push(await row.locator('strong').innerText());
    }
    check(orderNo+' 分销商商品、操作费和物流费',amounts,['$85.00','$2.00','$10.00']);
    for(const [username,shipping,total] of [['sup.split.platform','$4.00','$28.00'],['sup.split.external','$3.00','$25.00']]){
      const page=await workspace(username,'订单管理');
      await page.locator('.supplier-orders-table tr').filter({hasText:orderNo}).locator('[data-supplier-task]').click();
      const goods=page.locator('.supplier-unified-section').filter({has:page.getByRole('heading',{name:'商品与金额'})});
      const freight=goods.locator('.detail-row').filter({has:page.getByText('供应商履约运费',{exact:true})});
      check(orderNo+' '+username+' 履约运费和应付',[await freight.locator('strong').innerText(),await goods.locator('.supplier-unified-total strong').innerText()],[shipping,total]);
    }
  }finally{await browser.close();}
}

runLocalSite(verify).then(()=>console.log('PASS admin fee settings and historical charges on both sides of a split order'))
  .catch(e=>{console.error(e);process.exitCode=1;});
