const assert = require('node:assert/strict');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {seedCases} = require('../statement-reversal-journey.test.cjs');
const {go,write} = require('./workspace-helpers.cjs');

function seed(db,state) {
  state.collectionMethodConfig = {PayPal:{rate:5,fixed:1}};
  seedCases(db,state);
}

async function run(origin,password,root,prepare = seed) {
  const db = new DatabaseSync(join(root,'db','profitflow.db'));
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const read = () => JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    prepare(db,read());
    const oldOrders = read().orders;
    assert(oldOrders.some(o=>o.orderNo==='R9-S1' && !o.recipientName));
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    assert((await page.request.post(origin+'/api/login',{data:{username:'admin',password}})).ok());
    await page.goto(origin);
    await go(page,'代收费率');
    let reloads = 0;
    page.on('framenavigated',frame=>{if(frame===page.mainFrame()) reloads++;});
    const button = name => page.locator('[data-edit-admin-fee="'+name+'"]');
    async function checkRow(name,rate,fixed) {
      await page.locator('#action-drawer.show').waitFor({state:'hidden'});
      const row = page.getByRole('row').filter({has:button(name)});
      await row.getByText(rate,{exact:true}).waitFor();
      await row.getByText(fixed,{exact:true}).waitFor();
      assert.equal(reloads,0);
    }
    await button('PayPal').click();
    await page.locator('#admin-fee-rate').fill('4.25');
    await page.locator('#admin-fee-fixed').fill('0.35');
    await page.locator('#admin-fee-reason').fill('调整手续费');
    await write(page,page.locator('[data-save-admin-fee]'),'/state/changes');
    await checkRow('PayPal','4.25%','$0.35');
    assert.deepEqual(read().orders,oldOrders);
    await button('PayPal').click();
    await page.locator('#admin-fee-name').fill('PayPal 国内');
    await page.locator('#admin-fee-reason').fill('渠道更名');
    await page.route('**/api/state/changes',route=>route.fulfill({status:503,json:{error:'测试暂时中断'}}),{times:1});
    await page.locator('[data-save-admin-fee]').click();
    await page.locator('[data-save-retry]').waitFor();
    assert.equal(await page.locator('#admin-fee-name').inputValue(),'PayPal 国内');
    await write(page,page.locator('[data-save-retry]'),'/state/changes');
    await checkRow('PayPal 国内','4.25%','$0.35');
    assert.equal(await button('PayPal').count(),0);
    await page.locator('[data-new-collection-method]').click();
    await page.locator('#new-collection-name').fill('转账验收');
    await page.locator('#new-collection-reason').fill('开通新渠道');
    await write(page,page.locator('[data-save-new-collection-method]'),'/state/changes');
    await checkRow('转账验收','0.00%','$0.00');
    const saved = read();
    assert.deepEqual(saved.orders,oldOrders.map(o=>o.collectionMethod==='PayPal'?{...o,collectionMethod:'PayPal 国内'}:o));
    assert.equal(saved.auditLogs.filter(l=>l.action==='修改全局代收方式' && l.detail.includes('渠道更名')).length,1);
    const ops = await browser.newPage();
    assert((await ops.request.post(origin+'/api/login',{data:{username:'operations',password}})).ok());
    await ops.goto(origin);
    await go(ops,'订单管理');
    await ops.locator('#ops-order-search').fill('R9-S1');
    await ops.locator('#ops-order-results .order-filter-empty').waitFor();
    const buyer = await browser.newPage();
    assert((await buyer.request.post(origin+'/api/login',{data:{username:'distributor',password}})).ok());
    await buyer.goto(origin);
    await go(buyer,'分销商往来账');
    await buyer.locator('#workspace-content').getByText('R9-S1',{exact:true}).first().waitFor();
  } finally {await browser.close();db.close();}
}
if(require.main===module) runLocalSite(run).then(()=>console.log('PASS administrator edits, retries a rename and adds collection methods with historical orders'))
  .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={run};
