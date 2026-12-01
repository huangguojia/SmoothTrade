const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite,signIn} = require('../helpers/local-site.cjs');
const {go,write} = require('./workspace-helpers.cjs');

async function run(origin,password) {
  const admin = await signIn(origin,'admin',password);
  const category = '充电配件';
  const before = (await admin('state')).state;
  const adminOnly='管理员品类';
  await admin('state/changes',{changes:['categories','assignedCategories'].map(field=>({
    field,before:before[field],after:field==='categories'?[category,adminOnly]:[category],
  })),auditLogs:[]});
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    assert((await page.request.post(origin+'/api/login',{data:{username:'admin',password}})).ok());
    await page.goto(origin);
    await go(page,'供应商管理');
    for (const [account,name,type] of [['sup.charger','自营充电','self_operated'],['sup.cable','外部线材','external']]) {
      await page.locator('[data-supplier-new]').first().click();
      const drawer = page.locator('#action-drawer');
      await drawer.locator('#sup-type').selectOption(type);
      await drawer.locator('#sup-name').fill(name);
      await drawer.locator('#sup-username').fill(account);
      await drawer.locator('#sup-password').fill(password);
      await drawer.getByRole('checkbox',{name:new RegExp(category)}).check();
      await write(page,drawer.locator('[data-supplier-create]'),'/suppliers');
      await page.locator('.supplier-card').filter({hasText:name}).waitFor();
    }
    const cards = page.locator('.supplier-card').filter({hasText:category});
    assert.equal(await cards.count(),2);
    const accounts = (await admin('suppliers')).accounts;
    assert.deepEqual(accounts.find(a=>a.username==='sup.charger').defaultCategories,[category]);
    assert.deepEqual(accounts.find(a=>a.username==='sup.cable').defaultCategories,[]);
    const ops = await signIn(origin,'operations',password);
    await ops('skus/import',{rows:['HEAD','CABLE'].map(sku=>({sku,name:sku,category,currency:'USD',channel1:4,customerPrice:10,expected:null}))});
    const cable = accounts.find(a=>a.username==='sup.cable');
    await admin('suppliers/sku-binding',{sku:'CABLE',supplierId:cable.id,version:0});
    await go(page,'账号与角色');
    await page.locator('[data-new-customer]').click();
    await page.locator('#new-customer-name').fill('线材采购商');
    await page.locator('#new-customer-account').fill('cable.buyer');
    await page.locator('#new-customer-password').fill(password);
    const grantRow=page.locator('[data-grant-category="'+category+'"]');
    await grantRow.locator('select').selectOption('selected');
    assert.equal(await page.locator('[data-grant-category="'+adminOnly+'"] select').inputValue(),'none');
    await page.locator('[data-save-customer]').click();
    await grantRow.getByRole('checkbox',{name:/外部线材/}).check();
    await write(page,page.locator('[data-save-customer]'),'/customers');
    await page.locator('#workspace-content').getByText('cable.buyer',{exact:true}).waitFor();
    const buyer = await signIn(origin,'cable.buyer',password);
    assert.deepEqual((await buyer('state')).state.skus.map(s=>s.sku),['CABLE']);
    const operations=await browser.newPage();
    assert((await operations.request.post(origin+'/api/login',{data:{username:'operations',password}})).ok());
    await operations.goto(origin);
    await go(operations,'分销商管理');
    await operations.locator('[data-new-customer]').click();
    assert.equal(await operations.locator('#customer-supplier-scope').count(),0);
    await operations.locator('#new-customer-name').fill('运营开设采购商');
    await operations.locator('#new-customer-account').fill('ops.buyer');
    await operations.locator('#new-customer-password').fill(password);
    const {customer}=await write(operations,operations.locator('[data-save-customer]'),'/customers');
    const opsRow=operations.locator('#workspace-content tr').filter({hasText:'ops.buyer'});
    await opsRow.getByText('未授权采购').waitFor();
    assert.equal(await opsRow.locator('[data-edit-customer-grant]').count(),0);
    const pending=await signIn(origin,'ops.buyer',password);
    assert.deepEqual((await pending('state')).state.skus,[]);
    await go(page,'账号与角色');
    const adminRow=page.locator('#workspace-content tr').filter({hasText:'ops.buyer'});
    await adminRow.getByRole('button',{name:'采购授权',exact:true}).click();
    await grantRow.locator('select').selectOption('selected');
    await grantRow.getByRole('checkbox',{name:/自营充电/}).check();
    const path='/customers/'+customer.id+'/purchase-scope';
    await write(page,page.locator('[data-save-grant]'),path);
    await adminRow.getByText(/指定 1 家/).waitFor();
    assert.deepEqual((await pending('state')).state.skus.map(s=>s.sku),['HEAD']);
    await adminRow.getByRole('button',{name:'采购授权',exact:true}).click();
    await grantRow.getByRole('checkbox',{name:/自营充电/}).waitFor();
    assert(await grantRow.getByRole('checkbox',{name:/自营充电/}).isChecked());
    await grantRow.getByRole('checkbox',{name:/外部线材/}).check();
    await write(page,page.locator('[data-save-grant]'),path);
    await adminRow.getByText(/指定 2 家/).waitFor();
    assert.deepEqual((await pending('state')).state.skus.map(s=>s.sku).sort(),['CABLE','HEAD']);
    await adminRow.getByRole('button',{name:'采购授权',exact:true}).click();
    await grantRow.locator('select').selectOption('none');
    await write(page,page.locator('[data-save-grant]'),path);
    await adminRow.getByText('未授权采购').waitFor();
    assert.deepEqual((await pending('state')).state.skus,[]);
    await go(page,'品类权限');
    await page.locator('[data-new-category]').click();
    await page.locator('#new-category-name').fill('新增耗材');
    await page.locator('#new-category-reason').fill('验证单独采购授权');
    await write(page,page.locator('[data-save-category]'),'/state/changes');
    const latest=(await pending('state')).state.customers[0];
    assert.deepEqual(latest.visibleCategories,[]);
    assert.deepEqual((await buyer('state')).state.customers[0].visibleCategories,[category]);
  } finally {await browser.close();}
}
if(require.main===module) runLocalSite(run).then(()=>console.log('PASS operations account opening, admin category and supplier grants, distributor catalog and revocation'))
  .catch(error=>{console.error(error);process.exitCode=1;});
