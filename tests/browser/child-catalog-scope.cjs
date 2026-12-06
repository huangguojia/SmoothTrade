const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');
const {runLocalSite,signIn} = require('../helpers/local-site.cjs');
const {channelSite} = require('../helpers/channel-site.cjs');
const {go,write,readRow} = require('./workspace-helpers.cjs');

async function run(origin,password) {
  const admin = await signIn(origin,'admin',password);
  const ops = await signIn(origin,'operations',password);
  const {categories:[domestic,external]} = await channelSite(origin,password,admin,ops);
  const {customer:parent} = await admin('customers',{name:'独立一级',account:'catalog.parent',password});
  const action = (api,action,fields) => api('channels',{action,requestId:randomUUID(),...fields});
  await action(admin,'enable_portal',{parentId:parent.id});
  const a = await signIn(origin,parent.account,password);
  const account = 'catalog.child@example.test';
  await action(a,'create_child',{account,name:'独立二级',password});
  const childId = (await a('channels')).links.find(link=>link.account===account).childId;

  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    async function open(username) {
      const page = await browser.newPage({locale:'zh-CN',viewport:{width:1366,height:850}});
      page.setDefaultTimeout(7000);
      assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
      await page.goto(origin);
      return page;
    }
    const [manage,buyer] = await Promise.all([open('admin'),open(account)]);
    const problems = [];
    buyer.on('pageerror',error=>problems.push(error.message));
    buyer.on('dialog',dialog=>dialog.accept());
    const panel = buyer.locator('.product-catalog-panel');
    const filter = buyer.locator('#dist-category-filter');
    const scope = buyer.locator('[data-channel-catalog-scope]');
    const categoryButton = name => scope.getByRole('button').filter({hasText:name});
    const drawer = buyer.locator('#action-drawer.show');
    async function menu(name) {
      if(await drawer.isVisible())await drawer.locator('#close-drawer').click();
      await buyer.locator('#role-nav').getByRole('button',{name,exact:true}).click();
    }
    const orderPage = () => menu('创建与导入订单');
    const startOrder = () => buyer.locator('[data-single-order]').first().click();
    async function grant(id,names,removed=[]) {
      await go(manage,'品类权限');
      const row = manage.locator('[data-grant-customer="'+id+'"]');
      await row.getByRole('button',{name:'配置采购权限'}).click();
      for(const name of names)await manage.locator('[data-grant-category="'+name+'"] select').selectOption('all');
      for(const name of removed)await manage.locator('[data-grant-category="'+name+'"] select').selectOption('none');
      await write(manage,manage.locator('[data-save-grant]'),'/customers/'+id+'/purchase-scope');
      await row.getByText(new RegExp(names[0]+' · 全部供应商')).waitFor();
    }
    async function refreshCatalog() {
      const loaded = buyer.waitForResponse(r=>new URL(r.url()).pathname==='/api/state' && r.ok());
      await panel.locator('[data-refresh-table]').click();
      await loaded;
    }

    let reloads=0;
    buyer.on('framenavigated',frame=>{if(frame===buyer.mainFrame())reloads++;});
    // The B tab stays on its original home page while the admin grants purchase access.
    await buyer.locator('.distributor-identity').getByText('未授权采购',{exact:true}).waitFor();
    await grant(childId,[domestic,external]);
    const returned = () => buyer.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await returned();
    const identity = buyer.locator('.distributor-identity');
    await identity.getByText(new RegExp(external)).waitFor();
    assert((await identity.innerText()).includes(domestic));
    await menu('商品与价格');
    await refreshCatalog();
    await categoryButton(external).getByText('上级采购范围未覆盖',{exact:true}).waitFor();
    await categoryButton(domestic).click();
    assert.equal(await filter.inputValue(),domestic);
    assert.equal(await panel.locator('[data-profit-add]').count(),0);
    assert.deepEqual(await filter.locator('option').evaluateAll(options=>options.map(o=>o.value).sort()),['ALL',domestic,external].sort());
    await orderPage();
    await startOrder();
    await drawer.getByText(/上级采购范围未覆盖/).first().waitFor();
    assert.equal(await drawer.locator('[data-submit-single-order]').count(),0);
    console.log('PASS B 的采购授权已保存，A 未授权时提示原因，无法提交空订单');

    await menu('商品与价格');
    await categoryButton(external).getByText('上级采购范围未覆盖',{exact:true}).waitFor();
    await grant(parent.id,[external]);
    await returned();
    await categoryButton(external).getByText('待一级报价',{exact:true}).waitFor();
    assert.match(await categoryButton(domestic).innerText(),/上级采购范围未覆盖/);
    assert.equal(await panel.locator('[data-profit-add]').count(),0);
    await orderPage();
    await startOrder();
    await drawer.getByText(/待一级报价/).first().waitFor();
    assert.equal(await drawer.locator('[data-submit-single-order]').count(),0);
    console.log('PASS 双方授权后显示待一级报价，B 在报价前无法下单');

    await menu('商品与价格');
    await categoryButton(external).getByText('待一级报价',{exact:true}).waitFor();
    await action(a,'price',{childId,scope:'category',key:external,currency:'USD',add:2});
    await returned();
    await categoryButton(external).getByText('可采购',{exact:true}).waitFor();
    await categoryButton(external).click();
    const sku = 'CH-B';
    const product = await readRow(panel.locator('table'),sku);
    assert.equal(product['我的分销价'],'$12.00');
    assert.equal(await panel.locator('[data-profit-add]').count(),1);
    await categoryButton(domestic).click();
    assert.equal(await panel.locator('[data-profit-add]').count(),0);
    await orderPage();
    await startOrder();
    const line = drawer.locator('[data-order-line]').first();
    await line.waitFor();
    assert.deepEqual(await line.locator('.single-category option').allTextContents(),[external]);
    await line.locator('.single-sku').fill(sku);
    const choice = line.locator('[data-pick-single-sku="'+sku+'"]');
    assert.match(await choice.innerText(),/\$12\.00/);
    await choice.click();
    assert.equal(await line.locator('.single-sku').inputValue(),sku);
    assert.equal(await line.locator('[data-pick-single-sku="CH-A"]').count(),0);
    console.log('PASS 报价后只有对应品类可下单，目录和订单选择器均为 CH-B $12.00');

    // Revocation in the admin tab must neither wipe the B draft nor allow a stale SKU to be ordered.
    const details = {recipient:'草稿收件人',address1:'1 Test Street',city:'Test City',state:'CA',postal:'90001'};
    for(const [field,value] of Object.entries(details))await drawer.locator('#single-'+field).fill(value);
    await grant(childId,[domestic],[external]);
    await returned();
    assert.equal(await drawer.locator('#single-recipient').inputValue(),details.recipient);
    assert.equal(await line.locator('.single-sku').inputValue(),sku);
    const [rejected] = await Promise.all([
      buyer.waitForResponse(r=>new URL(r.url()).pathname==='/api/orders/actions/create'),
      drawer.locator('[data-submit-single-order]').click(),
    ]);
    assert(!rejected.ok());
    assert.match((await rejected.json()).error,/无权采购|未获渠道报价或品类授权|不可采购/);
    assert.equal(await drawer.locator('#single-recipient').inputValue(),details.recipient);
    assert.equal((await a('channels')).walletSales.length,0);
    await menu('商品与价格');
    await categoryButton(domestic).waitFor();
    await categoryButton(external).waitFor({state:'detached'});
    assert.equal(await panel.locator('[data-profit-add]').count(),0);
    assert.equal(reloads,0,'授权和报价的跨标签页刷新无需重载 B 页面');
    assert.deepEqual(problems,[]);
    console.log('PASS 撤权时保留在填草稿，服务端拒绝旧 SKU；返回商品页可见最新范围');
  } finally {
    await browser.close();
  }
}

runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
