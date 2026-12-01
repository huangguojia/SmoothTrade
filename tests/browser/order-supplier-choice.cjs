const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite,signIn} = require('../helpers/local-site.cjs');
const {go,write} = require('./workspace-helpers.cjs');

async function run(origin,password) {
  const admin=await signIn(origin,'admin',password), ops=await signIn(origin,'operations',password);
  const category='充电配件', other='工具', categories=[category,other];
  const initial=(await admin('state')).state;
  await admin('state/changes',{changes:['categories','assignedCategories'].map(field=>({field,before:initial[field],after:categories})),auditLogs:[]});
  const vendors=[
    {login:'sup.charge',name:'充电头厂',sku:'HEAD',qty:1},
    {login:'sup.cable',name:'线材厂',sku:'CABLE',qty:2},
    {login:'sup.other',name:'备用配件厂',sku:'SPARE'},
  ];
  for(const v of vendors){
    v.id=(await admin('suppliers',{name:v.name,username:v.login,password,categories:v===vendors[0]?categories:[category],inventoryMode:'external'})).id;
    v.api=await signIn(origin,v.login,password);
    for(const [sku,cat] of [[v.sku,category],...(v===vendors[0]?[['TOOL',other]]:[])]){
      const request=await v.api('suppliers/sku-requests',{kind:'create',sku,name:sku,category:cat,currency:'USD',supplyPrice:4,originPrices:{'国内发货':{unitPrice:4,currency:'USD',version:0}}});
      await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:10});
    }
    await admin('suppliers/shipping-rates',{supplierId:v.id,origin:'国内发货',shipping:0,currency:'USD',version:0});
  }
  const chosen=vendors.slice(0,2);
  await admin('customers',{account:'buyer.choose',name:'分销选品测试',password,supplierScope:[{category,supplierIds:chosen.map(v=>v.id)}]});
  await admin('category-fees',{category,reason:'测试订单不收附加费',expected:null,settings:{operation:0,logistics:0}});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const errors=[];
    async function login(username){
      const page=await browser.newPage({locale:'zh-CN'});
      page.setDefaultTimeout(8000);
      page.on('dialog',dialog=>dialog.accept());
      page.on('pageerror',e=>errors.push(e.message));
      assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
      await page.goto(origin);
      return page;
    }
    const buyer=await login('buyer.choose');
    await go(buyer,'创建与导入订单');
    await buyer.locator('[data-single-order]').first().click();
    for(const [k,value] of Object.entries({recipient:'验收',address1:'1 Test St',city:'Town',state:'CA',postal:'90001'}))
      await buyer.locator('#single-'+k).fill(value);
    for(const [index,v] of chosen.entries()){
      if(index)await buyer.locator('[data-add-order-line]').click();
      const row=buyer.locator('[data-order-line]').nth(index);
      const cat=row.locator('.single-category'),supplier=row.locator('.single-supplier'),search=row.locator('.single-sku');
      if(!index){
        await buyer.setViewportSize({width:390,height:844});
        for(const control of [cat,supplier,search,row.locator('.single-qty')]){
          const b=await control.boundingBox();
          assert(b && b.x>=0 && b.x+b.width<=391,'手机宽度下商品选项应完整可见');
        }
        await buyer.setViewportSize({width:1280,height:800});
      }
      assert.equal(await cat.inputValue(),'');
      assert(await supplier.isDisabled());
      await cat.selectOption(category);
      assert(await search.isDisabled());
      assert.deepEqual((await supplier.locator('option').allTextContents()).sort(),['请选择供应商',...chosen.map(v=>v.name)].sort());
      if(!index){
        await supplier.selectOption(vendors[1].id);
        await search.click();
        assert.deepEqual(await row.locator('[data-pick-single-sku]').evaluateAll(opts=>opts.map(o=>o.dataset.pickSingleSku)),['CABLE']);
        await row.locator('[data-pick-single-sku="CABLE"]').click();
        await cat.selectOption(other);
        assert.equal(await supplier.inputValue(),v.id);
        assert.equal(await search.inputValue(),'');
        await search.click();
        await row.locator('[data-pick-single-sku="TOOL"]').click();
        await cat.selectOption(category);
        assert(await search.isDisabled());
        await supplier.selectOption(vendors[1].id);
        await search.fill('CABLE');
        await row.locator('[data-pick-single-sku="CABLE"]').click();
      }
      await supplier.selectOption(v.id);
      assert.equal(await search.inputValue(),'');
      await search.click();
      assert.deepEqual(await row.locator('[data-pick-single-sku]').evaluateAll(opts=>opts.map(o=>o.dataset.pickSingleSku)),[v.sku]);
      await row.locator('[data-pick-single-sku="'+v.sku+'"]').click();
      await row.locator('.single-qty').fill(String(v.qty));
    }
    await buyer.locator('#single-order-type').selectOption('direct');
    await buyer.locator('#single-paid').fill('30');
    await buyer.locator('#single-pay-reference').fill('CHOICE-30');
    await buyer.locator('#single-proof').setInputFiles({name:'test.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\ntest receipt\n%%EOF')});
    for(const v of chosen)assert((await buyer.locator('#single-order-summary').innerText()).includes(v.name+' · '+v.sku+' × '+v.qty));
    const {orderNos:[no]}=await write(buyer,buyer.locator('[data-submit-single-order]'),'/orders/actions/create');
    await go(buyer,'我的订单');
    await buyer.locator('[data-order-detail="'+no+'"]').first().click();
    for(const v of chosen)assert((await buyer.locator('[data-order-sku-row]').filter({hasText:v.sku}).innerText()).includes('下单供应商：'+v.name));
    const operations=await login('operations');
    await go(operations,'订单管理');
    await operations.locator('[data-review-order-open="'+no+'"]').click();
    await operations.locator('[data-routing-mode]').waitFor();
    assert.equal(await operations.locator('[data-routing-mode]').inputValue(),'supplier');
    assert.deepEqual(await operations.locator('[data-routing-mode] option:enabled').allTextContents(),['供应商直发']);
    for(const v of chosen){
      const control=operations.locator('[data-routing-sku="'+v.sku+'"]');
      assert.equal(await control.inputValue(),v.id);
      assert.deepEqual(await control.locator('option:enabled').allTextContents(),[v.name]);
    }
    await operations.locator('#combined-decision').selectOption('confirm');
    await write(operations,operations.locator('[data-review-order][data-decision=approve]'),'/review_order');
    for(const v of chosen){
      const page=await login(v.login);
      await go(page,'订单管理');
      const row=page.locator('.supplier-orders-table tr').filter({hasText:no});
      const cells=await row.innerText();
      assert(cells.includes(v.sku+' × '+v.qty));
      assert(!cells.includes(chosen.find(peer=>peer!==v).sku));
      const tasks=(await v.api('supplier-tasks')).tasks.filter(t=>t.order_no===no);
      assert.equal(tasks.length,1);
      const [task]=tasks;
      assert.deepEqual([task.supplier_id,task.status,task.payload.items.map(i=>[i.sku,i.qty])],[v.id,'待接单',[[v.sku,v.qty]]]);
      await v.api('supplier-tasks/'+task.id+'/action',{action:'accept',version:task.version});
      assert.equal((await v.api('supplier-tasks')).tasks.find(t=>t.id===task.id).status,'备货中');
      console.log(no,v.name,v.sku,'×',v.qty,'已接单');
    }
    assert.equal((await vendors[2].api('supplier-tasks')).tasks.length,0);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
runLocalSite(run).then(()=>console.log('PASS order-time supplier choice, operations routing and supplier acceptance'))
  .catch(error=>{console.error(error);process.exitCode=1;});
