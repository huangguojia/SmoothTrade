const assert = require('node:assert/strict');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {seedCases} = require('../statement-reversal-journey.test.cjs');
const {go,write} = require('./workspace-helpers.cjs');

function seedFullCatalog(db,state) {
  state.categories=Array.from({length:18},(_,i)=>'测试品类 '+(i+1));
  state.assignedCategories=[state.categories[0]];
  state.systemUsers.find(user=>user.role==='运营').categories=[state.categories[0]];
  state.customers[0].visibleCategories=[state.categories[1]];
  seedCases(db,state);
}
async function run(origin,password,root,seed=seedFullCatalog) {
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const raw=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    seed(db,raw());
    const before=raw().orders;
    const customerAccess=()=>raw().customers.map(({id,visibleCategories,supplierScope})=>({id,visibleCategories,supplierScope}));
    const operatorAccess=()=>raw().systemUsers.filter(u=>u.role==='运营').map(({id,categories})=>({id,categories}));
    const initialCustomers=customerAccess(),initialOperators=operatorAccess(),initialAssigned=raw().assignedCategories;
    const p=await browser.newPage();
    p.setDefaultTimeout(7000);
    assert((await p.request.post(origin+'/api/login',{data:{username:'admin',password}})).ok());
    await p.goto(origin);
    await go(p,'品类权限');
    let reloads=0;
    p.on('framenavigated',frame=>{if(frame===p.mainFrame())reloads++;});
    async function expectCategory(name) {
      const row=p.locator('.category-catalog').getByText(name,{exact:true});
      await row.waitFor();
      assert.equal(await row.count(),1);
      await p.locator('#action-drawer.show').waitFor({state:'hidden'});
      assert.equal(await p.locator('[data-admin-operation-category="'+name+'"]').isChecked(),false);
      assert(!raw().assignedCategories.includes(name));
      assert(operatorAccess().every(u=>!u.categories?.includes(name)));
      assert.deepEqual(customerAccess(),initialCustomers,'新增品类不应修改任何分销商的原授权');
      assert.equal(await p.locator('[data-admin-distributor-category]').count(),0);
      assert.equal(reloads,0,'保存品类须在同页更新');
    }
    await p.locator('[data-new-category]').click();
    await p.locator('#new-category-name').fill('园艺用品');
    await p.locator('#new-category-reason').fill('直接保存');
    await write(p,p.locator('[data-save-category]'),'/state/changes');
    await expectCategory('园艺用品');
    assert.deepEqual(operatorAccess(),initialOperators);
    assert.deepEqual(raw().assignedCategories,initialAssigned);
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
    await expectCategory('户外用品');
    assert.equal(raw().auditLogs.filter(log=>log.action==='新增品类' && log.orderNo==='户外用品').length,1);
    const part=p.locator('[data-admin-operation-category="户外用品"]');
    // Submit while the permission change is still being saved. The queued write also needs to update this page.
    let resumeGrant;
    const pauseGrant=new Promise(resolve=>{resumeGrant=resolve;});
    await p.route(path,async route=>{await pauseGrant;await route.continue();},{times:1});
    let grantSaved;
    try {
      const [request]=await Promise.all([
        p.waitForRequest(r=>r.url().endsWith('/api/state/changes')),
        part.check(),
      ]);
      grantSaved=request.response();
      assert.notEqual(await p.locator('#toast').textContent(),'运营品类权限已更新','服务器仍未保存时不能提示已更新');
      await p.locator('[data-new-category]').click();
      await p.locator('#new-category-name').fill('旅行用品');
      await p.locator('#new-category-reason').fill('授权保存期间提交');
      await p.locator('[data-save-category]').click();
    } finally {resumeGrant();}
    const toggle=await grantSaved;
    assert(toggle.ok(),JSON.stringify(await toggle.json()));
    await expectCategory('旅行用品');
    await go(p,'品类权限');
    assert(await part.isChecked());
    assert.deepEqual(raw().assignedCategories,[...initialAssigned,'户外用品']);
    assert.deepEqual(raw().orders,before);
  } finally {await browser.close();db.close();}
}
if(require.main===module) runLocalSite(run).then(()=>console.log('PASS visible category catalog and permissions without reload on immediate, retried and queued saves'))
  .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={run};
