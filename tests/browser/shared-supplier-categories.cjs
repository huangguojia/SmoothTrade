const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite,signIn} = require('../helpers/local-site.cjs');
const {go,write} = require('./workspace-helpers.cjs');

async function run(origin,password) {
  const admin = await signIn(origin,'admin',password);
  const category = '充电配件';
  const before = (await admin('state')).state;
  await admin('state/changes',{changes:['categories','assignedCategories'].map(field=>({
    field,before:before[field],after:[category],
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
    await page.locator('#customer-supplier-scope summary').filter({hasText:category}).click();
    await page.locator('#customer-supplier-scope').getByRole('checkbox',{name:/外部线材/}).check();
    await write(page,page.locator('[data-save-customer]'),'/customers');
    await page.locator('#workspace-content').getByText('cable.buyer',{exact:true}).waitFor();
    const buyer = await signIn(origin,'cable.buyer',password);
    assert.deepEqual((await buyer('state')).state.skus.map(s=>s.sku),['CABLE']);
  } finally {await browser.close();}
}
if(require.main===module) runLocalSite(run).then(()=>console.log('PASS shared supplier categories in the admin workbench'))
  .catch(error=>{console.error(error);process.exitCode=1;});
