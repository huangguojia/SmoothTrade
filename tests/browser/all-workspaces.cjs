const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFile}=require('node:fs/promises');
const {join}=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,signIn,grantCustomerCategories}=require('../helpers/local-site.cjs');
const {run:completeSplitOrder}=require('../mixed-supplier-fulfillment-journey.test.cjs');
const {go,write}=require('./workspace-helpers.cjs');

const distributor='业务概览 商品与价格 创建与导入订单 我的订单 采购付款 代收返款 分销商往来账 账户资料';
const suppliers=['工作概览','商品与 SKU','采购入库','库存管理','订单管理','财务中心'];
const menus={
  admin:'全局概览 账号与角色 品类权限 供应商管理 权限矩阵 专属价格 分销商订单收费 代收费率 审计日志'.split(' '),
  operations:['运营概览','订单管理','供应商履约','供应商结算','SKU 管理','分销商管理','报价导出','导入模板'],
  finance:'财务概览 收款对账 代收资金 返款复核 供应商结算 渠道收益结算 采购成本 利润报表 异常与审计'.split(' '),
  distributor:[...distributor.split(' '),'My Portal','创建下级','管理下级','下级价格总览','渠道收益'],
  'audit.child':'业务概览 商品与价格 创建与导入订单 我的订单 订单售后 采购付款 代收返款 分销商往来账 我的充值 账户资料'.split(' '),
  'sup.split.platform':suppliers,'sup.split.external':suppliers,
};
const pageTitles={'全局概览':'全局治理中心','专属价格':'分销商专属价格','代收费率':'代收方式与手续费','权限矩阵':'角色权限矩阵','审计日志':'全局审计日志','运营概览':'运营数据中心','报价导出':'报价与利润','财务概览':'财务控制中心','业务概览':'我的业务中心','商品与价格':'商品与专属价格'};
const detailButtons={
  '账号与角色':'new-system-user new-customer edit-cod-access reset-customer-password reset-system-user manage-operation-fees',
  '品类权限':'new-category edit-customer-grant','专属价格':'edit-category-markup edit-admin-price',
  '代收费率':'new-collection-method','分销商订单收费':'edit-category-fees',
  '供应商管理':'supplier-new supplier-bindings shipping-rules settlement-terms supplier-account',
  '分销商管理':'new-customer customer-detail reset-customer-password manage-operation-fees',
  'SKU 管理':'new-sku sku-review-list sku-image edit-sku','供应商履约':'fulfillment-detail supplier-task',
  '利润报表':'company-goods-margin finance-attribution manage-operation-fees',
  '商品与价格':'sku-image history-open','创建与导入订单':'single-order history-open','我的订单':'order-detail',
  '采购付款':'order-detail','账户资料':'edit-contact account-password',
  '商品与 SKU':'sku-propose supplier-product sku-review-list','采购入库':'purchase-import',
};

async function checkDrawer(page,button){
  await button.click();
  const drawer=page.locator('#action-drawer.show');
  await drawer.waitFor();
  assert.equal(await drawer.getAttribute('role'),'dialog');
  assert(await page.locator('#erp-shell').evaluate(el=>el.inert),'弹窗打开后背景应退出键盘顺序');
  await page.waitForFunction(()=>{
    const content=document.querySelector('#drawer-content')?.innerText.trim();
    return content && !/正在读取|首次加载中/.test(content);
  });
  assert((await drawer.locator('#drawer-title').innerText()).trim());
  assert.doesNotMatch(await drawer.innerText(),/\b(?:NaN|undefined|Infinity)\b|\[object Object\]|(?:读取|加载)失败/);
  await drawer.locator('#close-drawer').click();
  await drawer.waitFor({state:'hidden'});
}

async function checkHeader(page,username,menus){
  const search=page.locator('#top-search-input');
  await page.locator('.command-toggle').click();
  assert(await search.evaluate(el=>el===document.activeElement));
  await search.fill(username==='audit.child'?'下级价格总览':'没有这个模块');
  await search.press('Enter');
  await page.getByText('未找到可访问的模块',{exact:true}).waitFor();
  assert.equal(await page.locator('#role-nav [aria-current="page"]').getAttribute('title'),menus[0]);
  await search.fill(menus[1]);
  await search.press('Enter');
  assert.equal(await page.locator('#role-nav [aria-current="page"]').getAttribute('title'),menus[1]);
  await page.locator('#top-open-tabs .active [data-close-tab]').click();
  assert.equal(await page.locator('#role-nav [aria-current="page"]').getAttribute('title'),menus[0]);
  if(username==='admin'){
    const language=page.locator('.top-actions [data-language]');
    await language.selectOption('en');
    await search.fill('Distributor order charges');
    await search.press('Enter');
    await page.locator('#workspace-content').getByRole('heading',{name:'Distributor order charges',exact:true}).waitFor();
    await language.selectOption('zh-CN');
  }
  await checkDrawer(page,page.locator('#change-password-button'));
}

async function checkDownloads(page){
  const buttons=page.locator('#workspace-content').locator(
    '[data-template]:visible,[data-export="quote"]:visible,[data-export-orders]:visible,[data-export-finance]:visible,[data-export-admin-audit]:visible,[data-export-price-list]:visible');
  const files=[];
  for(const button of await buttons.all()){
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    const name=download.suggestedFilename();
    const content=await readFile(await download.path());
    assert(content.length>10,name+' 文件为空');
    if(name.endsWith('.xlsx'))assert.equal(content.subarray(0,2).toString(),'PK',name);
    else {assert.match(name,/\.csv$/i);assert(content.toString('utf8').includes(','),name);}
    files.push(name);
  }
  return files;
}

async function prepare(origin,password,root){
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try{
    const stamp=Date.now();
    const quote={base:'USD',quote:'CNY',rate:7,source:'测试报价',updatedAt:new Date(stamp).toISOString(),fetchedAt:stamp,validUntil:stamp+86400000};
    db.prepare('INSERT OR REPLACE INTO fx_rate_cache(pair,payload) VALUES(?,?)').run('USD/CNY',JSON.stringify(quote));
  }finally{db.close();}
  await completeSplitOrder(origin,password);
  const [admin,ops,parent]=await Promise.all(['admin','operations','distributor'].map(u=>signIn(origin,u,password)));
  const {customer}=await admin('customers',{account:'audit.child',name:'页面验收二级',password});
  await grantCustomerCategories(admin,customer,['甲类','乙类']);
  const action=(actor,name,fields)=>actor('channels',{action:name,requestId:randomUUID(),...fields});
  await action(admin,'enable_portal',{parentId:(await parent('session')).user.distributorId});
  await action(parent,'propose',{account:customer.account});
  const {id}=(await ops('channels')).requests.find(r=>r.account===customer.account);
  await action(ops,'approve_link',{id});
  await action(admin,'activate',{id});
  await action(parent,'price',{scope:'category',key:'乙类',add:2,currency:'USD',childId:customer.id});
  const buyer=await signIn(origin,customer.account,password);
  const finance=await signIn(origin,'finance',password);
  await action(finance,'topup',{parentId:(await parent('session')).user.distributorId,amount:100,reference:'PAGE-TOPUP',voucher:'PAGE'});
  await buyer('orders/actions/create',{requestId:randomUUID(),order:{referenceNo:'PAGE-CHILD',date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),
    recipientName:'页面验收',address1:'1 Test Road',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items:[{sku:'EXT-B',qty:1}]}});
}

async function checkContent(page){
  await page.waitForFunction(()=>{
    const body=document.querySelector('#workspace-content');
    return body?.querySelector('h2,h3,h4') && !/正在读取|首次加载中/.test(body.innerText);
  });
  const state=await page.locator('#workspace-content').evaluate(el=>({
    headings:[...el.querySelectorAll('h2,h3,h4')].filter(h=>h.getClientRects().length).map(h=>h.textContent.trim()),
    text:el.innerText,overflow:document.documentElement.scrollWidth-innerWidth,
  }));
  assert(state.headings.length>0 && state.text.length>15,'缺少页面内容');
  assert.doesNotMatch(state.text,/\b(?:NaN|undefined|Infinity)\b|\[object Object\]|(?:读取|加载)失败|无权访问/);
  assert(state.overflow<=1,'整页横向溢出 '+state.overflow+'px');
  return state.headings[0];
}

async function checkPage(page,label,username){
  const toggle=page.locator('#nav-toggle');
  if(username==='admin' && label==='全局概览' && await toggle.isVisible()){
    await toggle.click();
    assert(await page.locator('.erp-shell .main').evaluate(el=>el.inert));
    await page.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    assert(await toggle.evaluate(el=>el===document.activeElement));
  }
  if(await toggle.isVisible() && await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
  await page.locator('#role-nav').getByRole('button',{name:label,exact:true}).click();
  assert.equal(await page.locator('#role-nav [aria-current="page"]').getAttribute('title'),label);
  assert.equal(await page.locator('#workspace-title').textContent(),label);
  assert.equal(await page.locator('#top-open-tabs button.active').getAttribute('title'),label);
  const title=await checkContent(page);
  assert.equal(title,pageTitles[label]||label);
  if(username==='operations' && label==='订单管理' && page.viewportSize().width===390){
    const table=page.locator('.operations-order-scroll');
    assert(await table.evaluate(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).overflowX==='auto'));
    const headings=await table.locator('thead th').evaluateAll(cells=>cells.map(cell=>[cell.scrollWidth,cell.clientWidth]));
    assert(headings.every(([text,cell])=>text<=cell+1),'窄屏订单表头应可横向查阅且文字不能互相覆盖');
  }
  if(username==='admin' && label==='品类权限'){
    const trigger=page.locator('[data-new-category]').first();
    await trigger.click();
    const close=page.locator('#close-drawer');
    assert(await close.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Shift+Tab');
    assert(await page.locator('#drawer-content').evaluate(el=>el.contains(document.activeElement)));
    await page.keyboard.press('Tab');
    assert(await close.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');
    assert(await trigger.evaluate(el=>el===document.activeElement));
    assert(!await page.locator('#erp-shell').evaluate(el=>el.inert));
  }
  const panels=[];
  if(page.viewportSize().width===1440){
    const files=await checkDownloads(page);
    if(label==='导入模板')assert(files.length>=2,'须能下载 SKU 和订单模板');
    if(label==='报价导出')assert.equal(files.length,1);
    panels.push(...files);
  }
  const buttons=(detailButtons[label]||'').split(' ').filter(Boolean);
  if(label==='订单管理'){
    if(username==='operations')buttons.push('view-collection-rates','order-detail','view-payment-proofs','edit-operations-order','review-order-open');
    else buttons.push('supplier-task');
  }
  if(label==='采购入库' && username==='sup.split.platform')buttons.push('purchase-detail');
  for(const name of buttons){
    const button=page.locator('#workspace-content [data-'+name+']:visible').first();
    try{await checkDrawer(page,button);}
    catch(error){throw Error(name+' '+error.message);}
    panels.push(name);
  }
  const tabs=page.locator('[data-settlement-tab]');
  const keys=await tabs.evaluateAll(buttons=>buttons.map(b=>b.dataset.settlementTab));
  if(['财务中心','供应商结算'].includes(label)){
    const extra=username==='operations'?['bills']:username==='sup.split.platform'?['earnings']:[];
    assert.deepEqual(keys,[...extra,'available','batches','payments']);
  }
  for(const key of keys){
    const tab=page.locator('[data-settlement-tab="'+key+'"]');
    await tab.click();
    await page.locator('[data-settlement-tab="'+key+'"].active').waitFor();
    await checkContent(page);
    if(key==='batches'||key==='payments'){
      await checkDrawer(page,page.locator('#settlement-content [data-settlement-open]').first());
    }
    panels.push(await tab.innerText());
  }
  const group=page.locator('#fulfillment-group');
  if(await group.count())for(const value of ['supplier','order']){
    await group.selectOption(value);
    assert.equal(await group.inputValue(),value);
    await checkContent(page);
    panels.push(await group.locator(':checked').innerText());
  }
  return [title,...panels].join(' / ');
}

async function checkAccountActions(browser,origin,password){
  const page=await browser.newPage();
  async function login(username){
    assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
    await page.goto(origin);
  }
  await login('admin');
  await go(page,'账号与角色');
  await page.locator('[data-manage-operation-fees]').click();
  const customer=page.locator('[data-edit-operation-fee]').first();
  const id=await customer.getAttribute('data-edit-operation-fee');
  await customer.click();
  await page.locator('#operation-warehouse-profit').fill('3.25');
  await page.locator('#operation-logistics-fee').fill('4.50');
  const save=page.locator('[data-save-operation-fee]');
  await page.route('**/default-fees',r=>r.fulfill({status:503,json:{error:'模拟保存中断'}}),{times:1});
  await save.click();
  await page.getByText('模拟保存中断',{exact:true}).waitFor();
  assert(await save.isVisible());
  assert.equal(await page.locator('#operation-logistics-fee').inputValue(),'4.50');
  await write(page,save,'/customers/'+id+'/default-fees');
  await page.locator('#action-drawer.show').waitFor({state:'hidden'});
  await login('finance');
  await go(page,'利润报表');
  await page.getByRole('button',{name:'查看分销商默认费用'}).click();
  const fees=page.locator('#drawer-content .operation-fee-list');
  assert.match(await fees.innerText(),/操作费 \$3\.25 \+ 物流费 \$4\.50/);
  assert.equal(await fees.locator('input,button').count(),0);
  await page.close();

  const buyer=await browser.newPage();
  assert((await buyer.request.post(origin+'/api/login',{data:{username:'audit.child',password}})).ok());
  const other=await browser.newPage();
  assert((await other.request.post(origin+'/api/login',{data:{username:'audit.child',password}})).ok());
  await other.goto(origin);
  await buyer.goto(origin);
  const session=page=>page.evaluate(async()=>{
    const response=await fetch('/api/session');
    return {status:response.status,user:(await response.json()).user?.username};
  });
  for(const p of [buyer,other])assert.equal((await session(p)).user,'audit.child');
  await go(buyer,'账户资料');
  await buyer.locator('[data-account-password]').click();
  const newPassword='Updated!'+randomUUID()+'9';
  await buyer.locator('#current-password').fill(password);
  await buyer.locator('#new-password').fill(newPassword);
  await buyer.locator('#confirm-password').fill(newPassword);
  await write(buyer,buyer.locator('[data-submit-password]'),'/change-password');
  assert.equal((await session(buyer)).user,'audit.child');
  assert.equal((await session(other)).status,401);
  await other.close();
  const old=await buyer.request.post(origin+'/api/login',{data:{username:'audit.child',password}});
  assert.equal(old.status(),401);
  assert((await buyer.request.post(origin+'/api/login',{data:{username:'audit.child',password:newPassword}})).ok());
  await buyer.close();
}

async function audit(origin,password,root){
  await prepare(origin,password,root);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const issues=[];
  try{
    for(const [username,expected] of Object.entries(menus)){
      const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
      page.setDefaultTimeout(6500);
      let location=username+' 登录';
      page.on('pageerror',error=>issues.push(location+' '+error.message));
      page.on('response',r=>{
        const path=new URL(r.url()).pathname;
        if(path.startsWith('/api/') && r.status()>=400 && !(path==='/api/session'&&r.status()===401))
          issues.push(location+' '+r.status()+' '+path);
      });
      await page.goto(origin);
      await page.locator('#login-username').fill(username);
      await page.locator('#login-password').fill(password);
      await page.locator('.login-button').click();
      await page.locator('#role-nav button').first().waitFor();
      assert.equal(await page.locator('#signed-username').innerText(),username);
      assert.deepEqual(await page.locator('#role-nav button').evaluateAll(bs=>bs.map(b=>b.title)),expected);
      await checkHeader(page,username,expected);
      for(const [width,height] of [[1440,900],[390,844]]){
        await page.setViewportSize({width,height});
        const checked=[];
        for(const label of expected){
          location=username+' '+width+' '+label;
          try{checked.push(label+'='+await checkPage(page,label,username));}
          catch(error){
            const issue=location+' '+error.message.split('\n').slice(0,4).join(' ');
            console.error(issue);issues.push(issue);
            await page.reload();
          }
        }
        console.log(username,width,checked.join(' | '));
      }
      await page.close();
    }
    await checkAccountActions(browser,origin,password);
  }finally{await browser.close();}
  assert.deepEqual(issues,[]);
}

module.exports={menus,prepare,checkContent,detailButtons};
if(require.main===module) runLocalSite(audit).then(()=>console.log('PASS all role menus, workspaces and settlement tabs on desktop and mobile'))
  .catch(e=>{console.error(e);process.exitCode=1;});
