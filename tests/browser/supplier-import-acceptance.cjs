const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {chromium} = require('playwright');
const {runLocalSite, signIn} = require('../helpers/local-site.cjs');
const {go, write} = require('./workspace-helpers.cjs');

async function run(origin, password) {
  const admin = await signIn(origin, 'admin', password);
  const {state} = await admin('state');
  const groups = ['纸品', '书籍'];
  for(const field of ['categories','assignedCategories']){
    await admin('state/changes', {changes:[{field,before:state[field],after:groups}],auditLogs:[]});
  }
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
      assert.match(file.suggestedFilename(), i===0?/自营供应商/:/外部供应商/);
      const bytes=await readFile(await file.path());
      const headers=file.suggestedFilename().endsWith('.csv')?bytes.toString('utf8').split(/\r?\n/)[0]:
        await page.evaluate(data=>{
          const wb=XLSX.read(Uint8Array.from(data));
          return XLSX.utils.sheet_to_json(wb.Sheets.SKU,{header:1})[0].join(',');
        },Array.from(bytes));
      for(const column of ['参考采购成本','成本币种'])assert.equal(headers.includes(column),i===0);
      const rows = ['SKU,产品名称,品类,币种,供货价,国内供货价,国内价格币种'+(i===0?',参考采购成本,成本币种':''),
        ...codes[i].map((sku,j) => '"' + sku + '",套装,' + groups[i] + ',USD,8,8,USD'+(i===0?(j===0?',22.50,CNY':',0,USD'):'')),
        ',无编码,' + groups[i] + ',USD,3,3,USD'];
      await page.locator('#file-supplier-sku').setInputFiles({name:'货盘.csv', mimeType:'text/csv', buffer:Buffer.from(rows.join('\r\n'))});
      await page.locator('[data-submit-sku-batch]').waitFor();
      assert((await page.locator('#supplier-sku-import').innerText()).includes('需检查 1 行'));
      if(i===0)assert.match(await page.locator('#supplier-sku-import').innerText(),/CNY 22\.50/);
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
      if(codes[0].includes(code)){
        assert.match(await ops.locator('.sku-review-diff').innerText(),/内部成本变更/);
        assert.doesNotMatch(await ops.locator('.sku-review-diff').innerText(),/22\.50/);
      }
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
        if(i===0)assert.equal(product.referenceCost.unitPrice,product.sku==='KIT'?0:22.5);
        else assert(!Object.hasOwn(product,'referenceCost'));
        console.log('合同核对',i===2?'运营':'供应商',product.sku,amount);
      }
    }
    await paper.reload();await go(paper,'商品与 SKU');
    await paper.locator('.supplier-products-table').getByText('CNY 22.50',{exact:true}).waitFor();
    await paper.locator('[data-supplier-product="KIT"]').click();
    assert.match(await paper.locator('#drawer-content').innerText(),/USD 0\.00/);
    await go(ops,'SKU 管理');
    await ops.locator('[data-select-sku="KIT,01"]').check();
    await ops.locator('[data-delete-selected-skus]').click();
    await ops.locator('#delete-sku-reason').fill('清理本批未使用的一个套装');
    await write(ops,ops.locator('[data-confirm-delete-skus]'),'/state/changes');
    const after = (await admin('state')).state;
    assert.deepEqual(after.skus.map(p=>p.sku).sort(), ['01','KIT'], '只删除完整编码 KIT,01');
    const recreated=await readers[0]('suppliers/sku-requests',{kind:'create',sku:'KIT,01',name:'重新建档',category:groups[0],currency:'USD',supplyPrice:6});
    await readers[2]('suppliers/sku-requests/'+recreated.id+'/review',{decision:'approve',customerPrice:10});
    assert.equal((await readers[0]('suppliers/catalog')).products.find(p=>p.sku==='KIT,01').referenceCost,null);
    console.log('选中删除 KIT,01，保留独立编码',after.skus.map(p=>p.sku).sort());
  } finally {await browser.close();}
}
runLocalSite(run).then(()=>console.log('PASS both supplier imports, operator review and exact selected SKU deletion'))
  .catch(e=>{console.error(e);process.exitCode=1;});
