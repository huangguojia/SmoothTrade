const assert = require('node:assert/strict');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {seedCases} = require('../statement-reversal-journey.test.cjs');
const {go} = require('./workspace-helpers.cjs');

async function run(origin,password,root,seed=seedCases) {
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const raw=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    seed(db,raw());
    const before=raw().orders;
    const p=await browser.newPage();
    p.setDefaultTimeout(7000);
    assert((await p.request.post(origin+'/api/login',{data:{username:'admin',password}})).ok());
    await p.goto(origin);
    await go(p,'品类权限');
    await p.locator('[data-new-category]').click();
    await p.locator('#new-category-name').fill('户外用品');
    await p.locator('#new-category-reason').fill('新增货盘测试');
    const path='**/api/state/changes';
    await p.route(path,route=>route.fulfill({status:503,json:{error:'测试暂时中断'}}),{times:1});
    await p.locator('[data-save-category]').click();
    await p.locator('[data-save-retry]').waitFor();
    assert.equal(await p.locator('#new-category-name').inputValue(),'户外用品');
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/state/changes')),p.locator('[data-save-retry]').click()]);
    const result=await reply.json();
    assert(reply.ok(),JSON.stringify(result.errors||result.error));
    await go(p,'品类权限');
    assert.equal(await p.locator('.category-catalog').getByText('户外用品',{exact:true}).count(),1);
    const part=p.locator('[data-admin-distributor-category][data-category-name="户外用品"]').first();
    const [toggle]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/state/changes')),part.uncheck()]);
    assert(toggle.ok(),JSON.stringify(await toggle.json()));
    await go(p,'品类权限');
    assert.equal(await part.isChecked(),false);
    assert.deepEqual(raw().orders,before);
  } finally {await browser.close();db.close();}
}
if(require.main===module) runLocalSite(run).then(()=>console.log('PASS admin browser preserves category draft, retries once and edits grants beside R9 history'))
  .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={run};
