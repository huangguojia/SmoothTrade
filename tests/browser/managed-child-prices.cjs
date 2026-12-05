const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {runLocalSite,signIn,grantCustomerCategories}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,readRow,dollar}=require('./workspace-helpers.cjs');

async function acceptManagedPrices(origin,password,logins={}){
  const a=await signIn(origin,'distributor',password),before=await a('channels');
  const links=['channel.child','channel.child.b'].map(account=>before.links.find(l=>l.account===account));
  const sku='CH-B',category='外部货盘';
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function open(account){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:880}});page.setDefaultTimeout(9000);
    assert((await page.request.post(origin+'/api/login',{data:{username:account,password:logins[account]||password}})).ok());
    await page.goto(origin);return page;
  }
  try{
    const [parent,...buyers]=await Promise.all(['distributor',...links.map(l=>l.account)].map(open));
    await go(parent,'管理下级');
    const detail=parent.locator('[data-managed-detail]'),drawer=parent.locator('#action-drawer.show [data-managed-price-editor]');
    const section=title=>detail.locator('section.panel').filter({has:parent.getByRole('heading',{name:title,exact:true})});
    const priceRow=(type,key)=>section(type==='sku'?'SKU 定价':'品类定价').getByRole('row').filter({has:parent.getByText(key,{exact:true})});
    async function choose(i){
      await parent.locator('[data-managed-list] tr').filter({has:parent.getByText(links[i].account,{exact:true})}).getByRole('button',{name:'定价',exact:true}).click();
      await detail.getByText('定价对象',{exact:true}).waitFor();
      assert.equal(await detail.locator('.managed-identity h3').innerText(),links[i].child);
      assert.equal(await detail.locator('.managed-identity bdi').innerText(),links[i].account);
    }
    async function edit(i,scope,value,restore=false){
      await choose(i);
      const key=scope==='sku'?sku:category;
      await priceRow(scope,key).locator('[data-edit-price]').click();
      await drawer.getByText(links[i].account,{exact:true}).waitFor();
      const form=drawer.locator('form').filter({has:parent.getByRole('button',{name:restore?'恢复品类定价':'保存定价',exact:true})});
      assert.equal(await form.locator('[name=childId]').inputValue(),links[i].childId);
      if(!restore)await form.locator('input[type=number]').fill(String(value));
      const previous=await detail.locator('.managed-identity').elementHandle();
      const [response]=await Promise.all([parent.waitForResponse(r=>r.url().endsWith('/api/channels') && r.request().method()==='POST'),form.getByRole('button').click()]);
      assert(response.ok(),JSON.stringify(await response.json()));await parent.waitForFunction(el=>!el.isConnected,previous);
      await detail.getByText('定价对象',{exact:true}).waitFor();
      assert.equal(await detail.locator('.managed-identity h3').innerText(),links[i].child);
      assert(await priceRow(scope,key).locator('[data-edit-price]').evaluate(el=>document.activeElement===el));
    }
    async function check(expected,sources,base=10){
      for(const [i,page] of buyers.entries()){
        await go(page,'商品与价格');
        const row=await readRow(page.locator('.product-catalog-panel table'),sku);
        assert.equal(row['我的分销价'],dollar(expected[i]));
        await choose(i);
        const cells=await priceRow('sku',sku).locator('.portal-cell-value').allTextContents();
        assert.deepEqual(cells.slice(3,6),[dollar(base),dollar(expected[i]),sources[i]]);
        if(i===1)assert.equal(await section('SKU 定价').getByText('CH-A',{exact:true}).count(),0);
      }
      console.log('PASS CH-B 甲 / 乙',expected.map(dollar).join(' / '));
    }
    const cat='沿用品类加价',own='SKU 单独定价';
    await check([12,15],[cat,cat]);
    await go(parent,'下级价格总览');
    const comparison=parent.locator('[data-price-comparison]'),filters=parent.locator('.child-price-filters');
    const compareRow=i=>comparison.getByRole('row').filter({has:parent.getByText(links[i].account,{exact:true})})
      .filter({has:parent.getByRole('cell',{name:sku,exact:true})});
    assert.equal(await parent.locator('#channel-panel [data-channel-action=price]').count(),0);
    await filters.getByLabel('搜索 SKU').fill('ch-b');await filters.getByLabel('品类',{exact:true}).selectOption(category);
    for(const [i,value] of [12,15].entries())await compareRow(i).getByText(dollar(value),{exact:true}).waitFor();
    await filters.getByLabel('下级账号').selectOption(links[0].childId);
    assert.equal(await comparison.locator('tbody tr').count(),1);
    await filters.getByLabel('品类',{exact:true}).selectOption('国内货盘');
    await comparison.getByText('符合条件的价格记录 0 条').waitFor();
    await filters.getByLabel('品类',{exact:true}).selectOption(category);
    await parent.setViewportSize({width:390,height:844});
    assert(await parent.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await compareRow(0).getByRole('button',{name:'调整',exact:true}).click();
    await drawer.getByText(links[0].account,{exact:true}).waitFor();await drawer.getByText(sku,{exact:true}).waitFor();
    const firstForm=drawer.locator('form').first();
    await firstForm.getByLabel('定价方式').selectOption('percent');await firstForm.locator('[name=rate]').fill('30');
    assert.match(await firstForm.locator('output').innerText(),/每件加价 \+\$3\.00 · 二级采购价 \$13\.00/);
    await firstForm.getByRole('button',{name:'保存定价'}).click();
    await priceRow('sku',sku).getByText('$13.00',{exact:true}).waitFor();
    await detail.getByRole('button',{name:'返回价格总览'}).click();
    await compareRow(0).getByText('$13.00',{exact:true}).waitFor();
    assert.equal(await filters.getByLabel('搜索 SKU').inputValue(),'ch-b');
    assert.equal(await filters.getByLabel('品类',{exact:true}).inputValue(),category);
    assert.equal(await filters.getByLabel('下级账号').inputValue(),links[0].childId);
    await filters.getByLabel('下级账号').selectOption('');await compareRow(1).getByText('$15.00',{exact:true}).waitFor();
    await parent.setViewportSize({width:1360,height:880});
    await go(parent,'管理下级');await check([13,15],[own,cat]);
    const admin=await signIn(origin,'admin',password),baseState=(await admin('state')).state;
    const account=baseState.customers.find(c=>c.id===links[0].parentId);
    const previousBase=baseState.priceOverrides?.[account.name]?.[sku]??null;
    let expectedBase=previousBase;
    for(const [value,base,prices] of [[12,12,[15.6,17]],[8,8,[10.4,13]],[previousBase,10,[13,15]]]){
      await admin('customers/'+account.id+'/pricing',{kind:'sku',key:sku,value,expected:expectedBase,reason:'验收库核对两种加价规则'});
      expectedBase=value;
      await go(parent,'下级价格总览');
      for(const [i,price] of prices.entries())await compareRow(i).getByText(dollar(price),{exact:true}).waitFor();
      await go(parent,'管理下级');await check(prices,[own,cat],base);
      assert.deepEqual((await a('channels')).sales,before.sales);
    }
    await edit(0,'sku',null,true);await check([12,15],[cat,cat]);
    await edit(0,'category',4.25);await check([14.25,15],[cat,cat]);
    await edit(0,'sku',16.75);await check([16.75,15],[own,cat]);
    await edit(1,'category',1.5);await check([16.75,11.5],[own,cat]);
    await parent.setViewportSize({width:390,height:844});
    await edit(1,'sku',10);await check([16.75,10],[own,own]);
    assert(await parent.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await edit(0,'category',1);await check([16.75,10],[own,own]);
    await edit(0,'sku',null,true);await check([11,10],[cat,own]);
    await choose(0);await priceRow('category',category).locator('[data-edit-price]').click();
    const categoryForm=drawer.locator('form').first();
    await categoryForm.getByLabel('定价方式').selectOption('percent');await categoryForm.locator('[name=rate]').fill('25');
    await categoryForm.getByRole('button',{name:'保存定价'}).click();await drawer.waitFor({state:'hidden'});
    await check([12.5,10],[cat,own]);
    const after=await a('channels');
    assert.deepEqual(after.sales,before.sales);
    const unchanged=r=>!links.some(l=>l.childId===r.childId) || ![sku,category].includes(r.key);
    assert.deepEqual(after.rules.filter(unchanged),before.rules.filter(unchanged));
  }finally{await browser.close();}
}
async function seedManagedPriceAccounts(origin,password){
  const fixture=await setup(origin,password);
  const {admin,ops,a,post}=fixture;
  const {customer}=await admin('customers',{name:'二级乙',account:'channel.child.b',password});
  await grantCustomerCategories(admin,customer,['外部货盘']);
  await post(a,'propose',{account:customer.account});const {id}=(await ops('channels')).requests.at(-1);
  await post(ops,'approve_link',{id});await post(admin,'activate',{id});
  await post(a,'price',{childId:customer.id,scope:'category',key:'外部货盘',currency:'USD',add:5});
  return fixture;
}
module.exports={acceptManagedPrices,seedManagedPriceAccounts};
if(require.main===module)runLocalSite(async(origin,password)=>{
  await seedManagedPriceAccounts(origin,password);
  await acceptManagedPrices(origin,password);
}).catch(e=>{console.error(e);process.exitCode=1;});
