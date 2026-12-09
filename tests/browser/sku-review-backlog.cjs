const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite, signIn, setupCategoryAccess} = require('../helpers/local-site.cjs');
const {go} = require('./workspace-helpers.cjs');

// Existing queues had no import batch IDs. Reproduce a real-sized queue without
// using any real catalog rows or approving requests in the user's database.
async function run(origin, password) {
  const admin = await signIn(origin, 'admin', password);
  const category = '测试货盘', endpoint = 'suppliers/sku-requests';
  await setupCategoryAccess(admin, (await admin('state')).state, [category]);
  async function vendor(username) {
    const {id} = await admin('suppliers', {username, name:username, password, categories:[category], supplierType:'self_operated'});
    return {id, api:await signIn(origin, username, password)};
  }
  const first = await vendor('sup.backlog'), second = await vendor('sup.separate');
  const prices = new Map();
  for (let i=0; i<123; i++) {
    const sku = 'LEGACY-' + String(i+1).padStart(3,'0');
    const currency = i % 2 === 0 ? 'USD' : 'CNY';
    const mills = 10176 + (i%74)*623;
    await first.api(endpoint, {kind:'create', sku, name:sku, category, currency, supplyPrice:mills/1000});
    // At a 25% markup, 8 mills of purchase price yield one cent of selling price.
    prices.set(sku, currency==='USD'?Math.round(mills/8)/100:42);
  }
  const separate = await second.api(endpoint, {kind:'create', sku:'SEPARATE', name:'另一家供应商', category, currency:'CNY', supplyPrice:9});
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const page = await browser.newPage({locale:'zh-CN'});
    page.setDefaultTimeout(15000);
    const auth = await page.request.post(origin+'/api/login',{data:{username:'operations',password}});
    assert(auth.ok());
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin);
    await go(page,'SKU 管理');
    await page.locator('[data-sku-review-list]').click();
    assert(await page.locator('[data-sku-bulk-decision="approve"]').isDisabled());
    await page.locator('[data-sku-review-select]').first().check();
    assert.equal(await page.locator('#sku-review-selected').innerText(),'已选 1 项');
    await page.locator('#sku-review-supplier').selectOption(first.id);
    assert.equal(await page.locator('#sku-review-selected').innerText(),'已选 0 项');
    assert(await page.locator('[data-sku-bulk-decision="reject"]').isDisabled());
    assert.equal(await page.locator('[data-sku-review-select]').count(),prices.size);
    await page.locator('#sku-review-select-all').check();
    assert.equal(await page.locator('#sku-review-selected').innerText(),'已选 '+prices.size+' 项');
    await page.locator('[data-sku-bulk-decision="approve"]').click();
    assert.equal(await page.locator('[data-sku-bulk-price]').count(), prices.size);
    await page.locator('[data-sku-common-price="CNY"]').fill('42');
    await page.locator('[data-sku-apply-price="CNY"]').click();
    await page.locator('[data-sku-markup="USD"]').fill('25');
    await page.locator('[data-sku-apply-markup="USD"]').click();
    await page.locator('[data-sku-bulk-submit]').click();
    await page.locator('#sku-bulk-results').waitFor({timeout:90000});
    const own = (await first.api(endpoint)).requests;
    assert.equal(own.length,prices.size);
    assert(own.every(r=>r.status==='已通过' && r.reviewedBy==='operations' && !r.importBatchId));
    const remaining = (await second.api(endpoint)).requests;
    assert.deepEqual(remaining.map(r=>[r.id,r.status]),[[separate.id,'待审核']]);
    const catalog = (await admin('state')).state.skus.filter(s=>prices.has(s.sku));
    assert.equal(catalog.length,prices.size);
    for (const item of catalog) assert.equal(item.customerPrice,prices.get(item.sku),item.sku);
    assert.deepEqual(errors,[]);
    console.log('123 条历史申请一次审批。62 条美元按各采购价加价 25%，61 条人民币填 42，另一家 1 条仍待审。');
  } finally { await browser.close(); }
}

runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
