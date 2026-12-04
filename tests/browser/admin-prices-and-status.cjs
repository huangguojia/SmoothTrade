const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { chromium } = require('playwright');
const { runLocalSite } = require('../helpers/local-site.cjs');
const { run: splitOrder } = require('../mixed-supplier-fulfillment-journey.test.cjs');
const { seedCases } = require('../statement-reversal-journey.test.cjs');
const { go } = require('./workspace-helpers.cjs');

async function run(origin, password, root) {
  await splitOrder(origin, password);
  const db = new DatabaseSync(join(root, 'db', 'profitflow.db'));
  const state = () => JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  const login = (page, username, pass = password) => page.request.post(origin + '/api/login', {data:{username,password:pass}});
  async function open(username) {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    assert((await login(page,username)).ok());
    await page.goto(origin);
    return page;
  }
  try {
    seedCases(db, state());
    const originalOrders = state().orders;
    const admin = await open('admin'), buyer = await open('distributor');
    const errors = [];
    for (const page of [admin,buyer]) page.on('pageerror', e => errors.push(e.message));
    const priceRow = admin.getByRole('row').filter({has:admin.locator('[data-edit-admin-price="EXT-B"]')});
    async function checkPrice(amount) {
      await go(admin,'专属价格');
      assert.equal(await priceRow.locator('td').nth(7).innerText(),amount);
      await go(buyer,'商品与价格');
      const buyerRow = buyer.getByRole('row').filter({has:buyer.locator('[data-profit-add="EXT-B"]')});
      await buyerRow.getByText(amount,{exact:true}).first().waitFor();
    }
    async function submit(selector, expectedStatus=200) {
      const [response] = await Promise.all([
        admin.waitForResponse(r=>r.request().method()==='POST' && r.url().startsWith(origin+'/api/')),
        admin.locator(selector).click(),
      ]);
      const result = await response.json();
      assert.equal(response.status(),expectedStatus,result.error);
      if (expectedStatus===200) await admin.locator('#action-drawer.show').waitFor({state:'hidden'});
    }
    await checkPrice('$20.00');
    await priceRow.locator('button').click();
    await admin.locator('#admin-special-price').fill('17.35');
    await admin.locator('#admin-price-reason').fill('审核协议价格');
    await admin.route('**/pricing',route=>route.fulfill({status:503,json:{error:'暂时无法保存协议价'}}),{times:1});
    await submit('[data-save-admin-price]',503);
    assert.equal(await admin.locator('#admin-special-price').inputValue(),'17.35');
    assert(await admin.locator('#action-drawer.show').isVisible());
    const stale = await open('admin');
    await go(stale,'专属价格');
    await stale.locator('[data-edit-admin-price="EXT-B"]').click();
    await stale.locator('#admin-special-price').fill('18.00');
    await stale.locator('#admin-price-reason').fill('旧表单');
    await submit('[data-save-admin-price]');
    const [conflict] = await Promise.all([stale.waitForResponse(r=>r.url().endsWith('/pricing')),stale.locator('[data-save-admin-price]').click()]);
    assert.equal(conflict.status(),409);
    assert.equal(await stale.locator('#admin-special-price').inputValue(),'18.00');
    await stale.close();
    await checkPrice('$17.35');
    await admin.locator('[data-edit-category-markup="乙类"]').click();
    await admin.locator('#admin-category-markup').fill('12.50');
    await admin.locator('#admin-markup-reason').fill('建立品类加价');
    await submit('[data-save-category-markup]');
    await checkPrice('$17.35');
    await admin.locator('[data-edit-category-markup="乙类"]').click();
    assert.equal(Number(await admin.locator('#admin-category-markup').inputValue()),12.5);
    await admin.locator('#admin-remove-markup').check();
    await admin.locator('#admin-markup-reason').fill('结束品类规则');
    await submit('[data-save-category-markup]');
    await priceRow.locator('button').click();
    await admin.locator('#admin-remove-price').check();
    await admin.locator('#admin-price-reason').fill('恢复默认价');
    await submit('[data-save-admin-price]');
    await checkPrice('$20.00');

    await go(admin,'账号与角色');
    const customer = state().customers.find(c=>c.account==='distributor');
    const sessionStatus = page => page.evaluate(async()=> (await fetch('/api/session')).status);
    const denied = await buyer.evaluate(async id=>(await fetch('/api/customers/'+id+'/pricing',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({kind:'sku',key:'EXT-B',value:1,expected:null,reason:'验收权限'}),
    })).status,customer.id);
    assert.equal(denied,403);
    const toggle = admin.locator('[data-toggle-distributor-user="'+customer.id+'"]');
    for (const [label,status] of [['停用',401],['启用',200]]) {
      assert.equal(await toggle.innerText(),label);
      await submit('[data-toggle-distributor-user="'+customer.id+'"]');
      await go(admin,'账号与角色');
      assert.equal((await login(buyer,'distributor')).status(),status);
      if (status===401) assert.equal(await sessionStatus(buyer),401);
    }
    await admin.locator('[data-new-system-user]').click();
    await admin.locator('#admin-user-name').fill('验收财务');
    await admin.locator('#admin-user-username').fill('qa.finance');
    await admin.locator('#admin-user-role').selectOption({label:'财务'});
    await submit('[data-save-system-user]');
    await go(admin,'账号与角色');
    const staff = state().systemUsers.find(a=>a.username==='qa.finance');
    const staffPage = await browser.newPage();
    assert((await login(staffPage,'qa.finance','Demo@2026')).ok());
    await staffPage.goto(origin);
    assert.equal(await sessionStatus(staffPage),200);
    await admin.locator('[data-reset-system-user="'+staff.id+'"]').click();
    const replacement = 'Finance!'+Date.now();
    await admin.locator('#system-reset-password').fill(replacement);
    await admin.locator('#system-reset-confirm').fill(replacement);
    await admin.locator('#system-reset-reason').fill('交接账号');
    await submit('[data-confirm-system-reset]');
    assert.equal(await sessionStatus(staffPage),401);
    assert((await login(staffPage,'qa.finance',replacement)).ok());
    assert.equal(await sessionStatus(staffPage),200);
    await go(admin,'账号与角色');
    await submit('[data-toggle-system-user="'+staff.id+'"]');
    await go(admin,'账号与角色');
    assert.equal(await sessionStatus(staffPage),401,'停用后原登录也应失效');
    await submit('[data-toggle-system-user="'+staff.id+'"]');
    assert((await login(staffPage,'qa.finance',replacement)).ok());
    await staffPage.close();
    const actions = state().auditLogs.filter(a=>a.orderNo===customer.name+'/EXT-B');
    assert.equal(actions.filter(a=>a.action==='修改专属价格').length,1);
    await go(admin,'审计日志');
    const downloadAudit = async()=>{
      const [file] = await Promise.all([admin.waitForEvent('download'),admin.locator('[data-export-admin-audit]').click()]);
      return (await readFile(await file.path(),'utf8')).trim();
    };
    await admin.locator('#date-mode').selectOption('all');
    assert((await downloadAudit()).includes('修改专属价格'));
    await admin.locator('#date-mode').selectOption('range');
    await admin.locator('#date-start').fill('2099-01-01');
    await admin.locator('#date-end').fill('2099-01-02');
    await admin.getByText('0 条记录',{exact:true}).waitFor();
    assert.equal((await downloadAudit()).split(/\r?\n/).length,1);
    assert.deepEqual(state().orders,originalOrders);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); db.close(); }
}
runLocalSite(run).then(()=>console.log('PASS pricing create/edit/remove and account status across refreshed workspaces'))
  .catch(e=>{console.error(e);process.exitCode=1;});
