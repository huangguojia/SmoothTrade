const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite, signIn} = require('../helpers/local-site.cjs');
const {go, write} = require('./workspace-helpers.cjs');

async function run(origin, password) {
  const admin = await signIn(origin, 'admin', password);
  const {state} = await admin('state');
  const groups = ['纸品', '书籍'];
  await admin('state/changes', {changes: ['categories','assignedCategories'].map(field => ({
    field, before: state[field], after: groups
  })), auditLogs: []});
  const accounts = [];
  for (const [i, category] of groups.entries()) {
    const username = 'sup.import.' + i;
    await admin('suppliers', {username, name: category, password, categories: [category],
      supplierType: i === 0 ? 'self_operated' : 'external', inventoryMode: i === 0 ? 'platform' : 'external'});
    accounts.push(username);
  }
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    async function login(username) {
      const page = await browser.newPage({locale:'zh-CN'});
      page.setDefaultTimeout(10000);
      const result = await page.request.post(origin + '/api/login', {data: {username, password}});
      assert(result.ok());
      await page.goto(origin);
      return page;
    }
    const [ops, paper, books] = await Promise.all(['operations', ...accounts].map(login));
    const readers = await Promise.all([...accounts, 'operations'].map(user => signIn(origin,user,password)));
    const codes = [['KIT,01', 'KIT'], ['01']];
    for (const [i, page] of [paper, books].entries()) {
      await go(page, '商品与 SKU');
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator('[data-template="supplier-sku"]').click()]);
      assert.match(file.suggestedFilename(), /供应商/);
      const rows = ['SKU,产品名称,品类,币种,供货价,国内供货价,国内价格币种',
        ...codes[i].map(sku => '"' + sku + '",套装,' + groups[i] + ',USD,8,8,USD'),
        ',无编码,' + groups[i] + ',USD,3,3,USD'];
      await page.locator('#file-supplier-sku').setInputFiles({name:'货盘.csv', mimeType:'text/csv', buffer:Buffer.from(rows.join('\r\n'))});
      await page.locator('[data-submit-sku-batch]').waitFor();
      assert((await page.locator('#supplier-sku-import').innerText()).includes('需检查 1 行'));
      await page.locator('[data-submit-sku-batch]').click();
      await page.locator('#supplier-sku-import [data-sku-review-list]').waitFor();
      const catalog = await readers[i]('suppliers/catalog');
      assert.equal(catalog.products.length, 0);
    }
    await go(ops,'SKU 管理');
    await ops.locator('[data-sku-review-list]').click();
    for (const code of codes.flat()) {
      const title = ops.getByText(code+' · 套装',{exact:true});
      await title.locator('xpath=ancestor::article').locator('[data-sku-request]').click();
      const decision = ops.locator('#sku-decision-form');
      await decision.locator('[name=customerPrice]').fill('10');
      await write(ops,decision.locator('[value=approve]'),'/review');
      await ops.locator('#sku-request-filter').waitFor();
    }
    for(const [i,reader] of readers.entries()) {
      const data = await reader('suppliers/catalog');
      const expected = i === 2 ? codes.flat() : codes[i];
      assert.deepEqual(data.products.map(p=>p.sku).sort(), [...expected].sort());
      for(const product of data.products){
        const amount = product.originPrices['国内发货'].unitPrice;
        assert.equal(amount,8);
        console.log('合同核对',i===2?'运营':'供应商',product.sku,amount);
      }
    }
    await go(ops,'SKU 管理');
    await ops.locator('[data-select-sku="KIT,01"]').check();
    await ops.locator('[data-delete-selected-skus]').click();
    await ops.locator('#delete-sku-reason').fill('清理本批未使用的一个套装');
    await write(ops,ops.locator('[data-confirm-delete-skus]'),'/state/changes');
    const after = (await admin('state')).state;
    assert.deepEqual(after.skus.map(p=>p.sku).sort(), ['01','KIT'], '只删除完整编码 KIT,01');
    console.log('选中删除 KIT,01，保留独立编码',after.skus.map(p=>p.sku).sort());
  } finally {await browser.close();}
}
runLocalSite(run).then(()=>console.log('PASS both supplier imports, operator review and exact selected SKU deletion'))
  .catch(e=>{console.error(e);process.exitCode=1;});
