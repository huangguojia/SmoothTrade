const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {chromium} = require('playwright');
const {runLocalSite, signIn} = require('../helpers/local-site.cjs');
const {go, write} = require('./workspace-helpers.cjs');

async function verifyBulkReview({admin, ops, paper, books, readers}) {
  const [self, external, operator] = readers;
  const path = 'suppliers/sku-requests';
  async function importRows(page, filename, rows) {
    await go(page, '商品与 SKU');
    await page.locator('#file-supplier-sku').setInputFiles({
      name:filename, mimeType:'text/csv', buffer:Buffer.from(rows.join('\r\n')),
    });
    await page.locator('[data-submit-sku-batch]').click();
    await page.locator('#supplier-sku-import [data-sku-review-list]').waitFor();
  }
  await importRows(paper, '纸品主货盘.csv', [
    'SKU,产品名称,品类,币种,供货价,国内供货价,国外供货价,参考采购成本,成本币种',
    'KIT,套装改款,,,9,9,12,19.27,CNY',
    'CNY-NEW,人民币新品,纸品,CNY,18,18,20,12.27,CNY',
    'USD-NEW,美元新品,纸品,USD,9,9,10,5.27,USD',
    'RACE,已被其他运营处理的新品,纸品,USD,8',
    'HOLD,本次不审批,纸品,USD,8',
  ]);
  await importRows(paper, '稍后处理.csv', ['SKU,产品名称,品类,币种,供货价','OTHER-BATCH,下一批,纸品,USD,8']);
  await importRows(books, '书籍新货盘.csv', ['SKU,产品名称,品类,币种,供货价','OTHER-SUPPLIER,书籍新品,书籍,CNY,12']);
  const applications=(await operator(path)).requests.filter(r=>r.status==='待审核');
  const bySku=new Map(applications.map(r=>[r.sku,r]));
  const main=bySku.get('KIT'), different=bySku.get('OTHER-BATCH'), other=bySku.get('OTHER-SUPPLIER');
  assert(main.importBatchId && different.importBatchId && other.importBatchId);
  assert.notEqual(main.importBatchId,different.importBatchId);
  assert.notEqual(main.supplierId,other.supplierId);
  await go(ops,'SKU 管理');
  await ops.locator('[data-sku-review-list]').click();
  await ops.locator('#sku-review-supplier').selectOption(main.supplierId);
  await ops.locator('#sku-review-batch').selectOption(main.importBatchId);
  const select=sku=>ops.locator('[data-sku-review-select="'+bySku.get(sku).id+'"]');
  const price=sku=>ops.locator('[data-sku-bulk-price="'+bySku.get(sku).id+'"]');
  assert.equal(await ops.locator('[data-sku-review-select]').count(),5);
  assert.equal(await select('OTHER-SUPPLIER').count(),0);
  assert.equal(await select('OTHER-BATCH').count(),0);
  await ops.locator('#sku-review-select-all').check();
  await select('HOLD').uncheck();
  await ops.locator('[data-sku-bulk-decision="approve"]').click();
  await price('CNY-NEW').waitFor();
  assert.equal(await price('KIT').count(),0);
  assert.equal(await price('HOLD').count(),0);
  assert.equal(await price('CNY-NEW').inputValue(),'');
  await ops.locator('[data-sku-bulk-submit]').click();
  assert.match(await ops.locator('#sku-bulk-error').innerText(),/默认分销价/);
  assert.equal((await operator(path)).requests.filter(r=>r.status==='待审核').length,applications.length);
  const preview=await ops.locator('#drawer-content').innerText();
  for(const text of ['KIT','CNY-NEW','USD-NEW','RACE','国内','国外','成本'])assert(preview.includes(text),'核对页缺少 '+text);
  for(const cost of ['19.27','12.27','5.27'])assert(!preview.includes(cost),'出现自营成本金额 '+cost);
  await ops.locator('[data-sku-common-price="USD"]').fill('17.35');
  await ops.locator('[data-sku-apply-price="USD"]').click();
  assert.equal(Number(await price('USD-NEW').inputValue()),17.35);
  assert.equal(Number(await price('RACE').inputValue()),17.35);
  assert.equal(await price('CNY-NEW').inputValue(),'');
  await price('CNY-NEW').fill('38.50');
  await operator(path+'/'+bySku.get('RACE').id+'/review',{decision:'reject',reason:'另一位运营已复核并驳回'});
  await ops.locator('[data-sku-bulk-submit]').click();
  const results=ops.locator('#sku-bulk-results');
  await results.locator('[data-sku-bulk-result="'+main.id+'"]').waitFor();
  for(const sku of ['KIT','USD-NEW','CNY-NEW','RACE']) {
    const result=await results.locator('[data-sku-bulk-result="'+bySku.get(sku).id+'"]').innerText();
    assert(result.includes(sku),'单项结果应包含 '+sku);
    if(sku==='RACE')assert.match(result,/已处理|冲突|未通过|失败|已驳回|未成功/);
  }
  const supplierHistory=(await self(path)).requests;
  for(const sku of ['KIT','USD-NEW','CNY-NEW','RACE','HOLD','OTHER-BATCH']){
    const row=supplierHistory.find(r=>r.id===bySku.get(sku).id);
    assert.equal(row.status,sku==='RACE'?'已驳回':['HOLD','OTHER-BATCH'].includes(sku)?'待审核':'已通过');
  }
  assert.equal((await external(path)).requests.find(r=>r.id===other.id).status,'待审核');
  const products=(await admin('state')).state.skus;
  const official=sku=>products.find(r=>r.sku===sku);
  assert.deepEqual([official('KIT').name,official('KIT').channel1,official('KIT').customerPrice],['套装改款',9,10]);
  assert.deepEqual([official('CNY-NEW').currency,official('CNY-NEW').customerPrice],['CNY',38.5]);
  assert.deepEqual([official('USD-NEW').currency,official('USD-NEW').customerPrice],['USD',17.35]);
  for(const sku of ['RACE','HOLD','OTHER-BATCH','OTHER-SUPPLIER'])assert(!official(sku));
  const updated=(await self('suppliers/catalog')).products.find(p=>p.sku==='KIT');
  assert.deepEqual([updated.originPrices['国内发货'].unitPrice,updated.originPrices['国外发货'].unitPrice,updated.referenceCost.unitPrice],[9,12,19.27]);
  console.log('自营同批次 5 条选 4 条，3 条生效、1 条已由其他运营驳回。同批未选、其他批次及外部供应商均保持待审。');
  await ops.locator('[data-sku-bulk-back]').click();
  await ops.locator('#sku-review-supplier').selectOption(other.supplierId);
  await ops.locator('#sku-review-batch').selectOption(other.importBatchId);
  await ops.locator('#sku-review-select-all').check();
  await ops.locator('[data-sku-bulk-decision="reject"]').click();
  await ops.locator('[data-sku-bulk-submit]').click();
  assert.match(await ops.locator('#sku-bulk-error').innerText(),/驳回原因/);
  await ops.locator('#sku-bulk-reason').fill('供货报价待补合同');
  await ops.locator('[data-sku-bulk-submit]').click();
  await results.locator('[data-sku-bulk-result="'+other.id+'"]').waitFor();
  const rejected=(await external(path)).requests.find(r=>r.id===other.id);
  assert.deepEqual([rejected.status,rejected.reason],['已驳回','供货报价待补合同']);
}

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
    const pending=(await readers[2]('suppliers/sku-requests')).requests;
    for (const code of codes.flat()) {
      const request=pending.find(row=>row.sku===code);
      await ops.locator('[data-sku-request="'+request.id+'"]').click();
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
    await verifyBulkReview({admin,ops,paper,books,readers});
  } finally {await browser.close();}
}
runLocalSite(run).then(()=>console.log('PASS supplier imports, single and bulk SKU decisions, isolated conflicts and exact selected SKU deletion'))
  .catch(e=>{console.error(e);process.exitCode=1;});
