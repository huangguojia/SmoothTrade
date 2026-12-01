const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');
const {runLocalSite, signIn, proof, setupCategoryAccess} = require('../helpers/local-site.cjs');
const {go, readRow, write} = require('./workspace-helpers.cjs');

async function run(origin, password) {
  const [admin, ops, buyer, finance] = await Promise.all(
    ['admin', 'operations', 'distributor', 'finance'].map(name => signIn(origin, name, password))
  );
  const vendors = [
    {sku:'SELF-PLAT', name:'自营一部', type:'self_operated', mode:'platform', unit:8, freight:3},
    {sku:'PARTNER-EXT', name:'直发一部', type:'external', mode:'external', unit:11, freight:2},
    {sku:'SELF-EXT', name:'自营二部', type:'self_operated', mode:'external', unit:9, freight:1},
    {sku:'PARTNER-PLAT', name:'直发二部', type:'external', mode:'platform', unit:12, freight:1},
  ];
  const date = new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'});
  const {state} = await admin('state');
  await setupCategoryAccess(admin, state, vendors.map(v => v.name), state.customers[0]);
  for (const vendor of vendors) {
    vendor.username = 'sup.' + vendor.sku.toLowerCase();
    const account = await admin('suppliers', {name:vendor.name, username:vendor.username, password,
      categories:[vendor.name], supplierType:vendor.type, inventoryMode:vendor.mode});
    vendor.id = account.id;
    vendor.api = await signIn(origin, vendor.username, password);
    const sku = await vendor.api('suppliers/sku-requests', {kind:'create', sku:vendor.sku, name:vendor.sku,
      category:vendor.name, currency:'USD', supplyPrice:vendor.unit,
      originPrices:{'国内发货':{unitPrice:vendor.unit, currency:'USD', version:0}}});
    await ops('suppliers/sku-requests/' + sku.id + '/review', {decision:'approve', customerPrice:15});
    await admin('suppliers/shipping-rates', {supplierId:vendor.id, origin:'国内发货',
      shipping:vendor.freight, currency:'USD', version:0});
  }

  async function splitOrder(pair) {
    const requestId = randomUUID();
    const payment = await buyer('order-draft-proof', proof('buyer-' + pair[0].sku, requestId));
    const reference = 'PAY-' + pair[0].sku;
    const {orderNos} = await buyer('orders/actions/create', {requestId, order:{referenceNo:'ORD-' + pair[0].sku,
      date, recipientName:'Test Buyer', address1:'1 Test Road', city:'Town', state:'CA', postalCode:'90001',
      country:'US', cod:false, items:pair.map(v => ({sku:v.sku, qty:2}))},
      payment:{amount:60, method:'Bank Transfer', reference, proof:payment, proofs:[payment]}});
    assert.equal(orderNos.length, 1);
    const [no] = orderNos;
    await ops('orders/' + no + '/actions/review_order', {approved:true, operation:0, logistics:0,
      confirmPayment:false, source:'supplier', assignments:pair.map(v => ({sku:v.sku, supplierId:v.id, origin:'国内发货'}))});
    await ops('orders/' + no + '/actions/payment_review', {approved:true, paid:60, paymentReference:reference});
    for (const vendor of pair) {
      const [task] = (await vendor.api('supplier-tasks')).tasks;
      assert.equal(task.order_no, no);
      vendor.orderNo = no;
      vendor.task = task.id;
      const {bill} = (await vendor.api('suppliers/finance')).records.find(r => r.taskId === task.id);
      await vendor.api('suppliers/finance/' + task.id, {action:'acknowledge', version:bill.version});
    }
  }

  async function taskAction(vendor, actor, update) {
    const task = (await vendor.api('supplier-tasks')).tasks.find(t => t.id === vendor.task);
    await actor('supplier-tasks/' + vendor.task + '/action', {...update, version:task.version});
  }

  async function pay(vendor) {
    const [row] = (await vendor.api('supplier-settlements')).available;
    assert.equal(row.orderNo, vendor.orderNo);
    const {id} = await vendor.api('supplier-settlements/create', {taskIds:[row.taskId],
      versions:{[row.taskId]:row.billVersion}, requestId:randomUUID()});
    const path = 'supplier-settlements/' + id;
    const apply = async (actor, data) => actor(path + '/action', {...data, version:(await actor(path)).batch.version});
    await apply(ops, {action:'approve'});
    const reference = 'BANK-' + vendor.sku;
    const receipt = await finance(path + '/proof', proof(reference));
    await apply(finance, {action:'pay', amount:vendor.unit * 2 + vendor.freight, requestId:randomUUID(),
      reference, proofs:[receipt]});
    return id;
  }

  await splitOrder(vendors.slice(0, 2));
  await splitOrder(vendors.slice(2));
  const [owned, partner, ownExternal, partnerPlatform] = vendors;
  const emptyVendor = {name:'未启用货盘的自营部', username:'sup.empty-goods', type:'self_operated'};
  await admin('suppliers', {name:emptyVendor.name, username:emptyVendor.username, password,
    supplierType:emptyVendor.type, categories:[], inventoryMode:'platform'});
  await taskAction(partner, partner.api, {action:'exception', issueKind:'物流异常', note:'承运商暂缓取件'});
  await taskAction(ownExternal, ownExternal.api, {action:'exception', issueKind:'申报缺货', note:'外部仓尚缺实物'});
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const browserErrors = [];
    for (const vendor of [...vendors, emptyVendor]) {
      vendor.page = await browser.newPage({locale:'zh-CN'});
      vendor.page.setDefaultTimeout(10000);
      vendor.page.on('pageerror', error => browserErrors.push(error.message));
      const login = await vendor.page.request.post(origin + '/api/login', {data:{username:vendor.username, password}});
      assert(login.ok());
      await vendor.page.goto(origin);
    }
    const metric = (v, key) => v.page.locator('[data-supplier-metric="' + key + '"]');
    function ownOnly(v, content) {
      for (const other of vendors.filter(other => other !== v)) {
        assert(!content.includes(other.sku), v.sku + ' 出现其他供应商 SKU ' + other.sku);
      }
    }
    async function overview(v, {financeUnavailable=false} = {}) {
      await v.page.reload();
      const home = v.page.locator('#role-nav').getByRole('button', {name:'工作概览', exact:true});
      await home.waitFor({state:'attached'});
      if (await home.getAttribute('aria-current') !== 'page') {
        const toggle = v.page.locator('#nav-toggle');
        if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
        await home.click();
      }
      const expected = ['shipping','exceptions','shippedToday','shippedMonth','inTransit','deliveredMonth',
        ...(v.type === 'self_operated' ? ['inventory','margin','shortage',...(financeUnavailable ? [] : ['receivable'])] : ['claimable','receipts'])];
      await Promise.all(expected.map(key => metric(v, key).waitFor()));
      const keys = await v.page.locator('[data-supplier-metric]').evaluateAll(rows => rows.map(r => r.dataset.supplierMetric));
      assert.deepEqual(keys.sort(), expected.sort(), v.name + ' 首页');
    }
    async function metricCount(v, key, tasks, pieces) {
      const content = (await metric(v, key).innerText()).replace(/\s/g, '');
      assert.match(content, new RegExp('(?:^|\\D)' + tasks + '单'), v.name + ' ' + key + ': ' + content);
      if (pieces !== undefined)
        assert.match(content, new RegExp('(?:^|\\D)' + pieces + '件'), v.name + ' ' + key + ': ' + content);
    }
    async function detail(v, key, expected) {
      await metric(v, key).click();
      const rows = v.page.locator('[data-supplier-metric-detail="' + key + '"]');
      await rows.waitFor();
      const content = await rows.innerText();
      for (const item of expected) {
        if (item instanceof RegExp) assert.match(content, item);
        else assert(content.includes(item), key + ' 明细缺少 ' + item + '\n' + content);
      }
      ownOnly(v, content);
      await v.page.locator('#close-drawer').click();
    }
    await overview(emptyVendor);
    for (const key of ['inventory','margin','receivable']) {
      const card = await metric(emptyVendor, key).innerText();
      assert.match(card, /0\.00/);
      assert.doesNotMatch(card,/暂无|待补|未同步/);
    }
    for (const key of ['shipping','exceptions','shippedToday','shippedMonth'])
      await metricCount(emptyVendor, key, 0, 0);
    await metricCount(emptyVendor, 'inTransit', 0);
    await metricCount(emptyVendor, 'deliveredMonth', 0);
    await go(emptyVendor.page, '财务中心');
    const settlements = emptyVendor.page.locator('#settlement-content');
    for (const [tab,label] of [['available','0 笔可结算订单'],['batches','0 张结算单'],['payments','0 笔收款记录']]) {
      await emptyVendor.page.locator('[data-settlement-tab="' + tab + '"]').click();
      await settlements.getByText(label, {exact:true}).waitFor();
    }
    await go(emptyVendor.page, '采购入库');
    await emptyVendor.page.locator('#workspace-content').getByText(/0\s*个采购批次/).first().waitFor();
    await go(emptyVendor.page, '库存管理');
    await emptyVendor.page.locator('#supplier-valued-inventory').getByText(/0\s*个\s*SKU/i).first().waitFor();
    for (const vendor of vendors) await overview(vendor);
    await metricCount(owned, 'shipping', 1, 2);
    await metricCount(owned, 'shippedToday', 0, 0);
    await metricCount(owned, 'shippedMonth', 0, 0);
    await metricCount(ownExternal, 'exceptions', 1, 2);
    await detail(ownExternal, 'exceptions', [ownExternal.orderNo, ownExternal.sku, '外部仓尚缺实物']);
    await detail(owned, 'shipping', [owned.orderNo, owned.sku]);
    await detail(owned, 'shortage', [owned.sku]);
    await detail(ownExternal, 'shortage', [ownExternal.orderNo, '申报缺货', '外部仓尚缺实物']);
    await detail(partner, 'exceptions', [partner.orderNo]);
    await detail(partnerPlatform, 'shipping', [partnerPlatform.orderNo]);
    console.log('四种供应商与库存方式的首页已核对；缺货、异常与待发货可追至本方任务。');
    await taskAction(partner, ops, {action:'resume', note:'承运商已恢复'});
    await taskAction(ownExternal, ops, {action:'resume', note:'外部仓已补齐实物'});
    for (const vendor of vendors) {
      if (vendor.mode === 'platform') {
        const number = 'IN-' + vendor.sku;
        const purchase = {poNo:number, date, sku:vendor.sku, qty:5, price:3, currency:'USD', status:'已入库'};
        await vendor.api('state/changes', {changes:[{field:'purchases', key:number, before:[], after:[purchase]}], auditLogs:[]});
      }
      if (vendor !== owned) {
        await taskAction(vendor, vendor.api, {action:'ship', carrier:'UPS', trackingNo:'UPS-' + vendor.sku});
        continue;
      }
      const page = owned.page;
      await page.setViewportSize({width:390,height:844});
      const financePaths = ['/api/suppliers/finance', '/api/supplier-settlements'];
      const financeRequest = url => financePaths.includes(url.pathname);
      const failedReads = new Set();
      await page.route(financeRequest, route => {
        const req = route.request();
        if (req.method() !== 'GET') return route.continue();
        failedReads.add(new URL(req.url()).pathname);
        return route.fulfill({status:503, json:{error:'测试：财务读取暂时不可用'}});
      });
      await overview(owned, {financeUnavailable:true});
      await metricCount(owned, 'shipping', 1, 2);
      const outside = await page.locator('[data-supplier-metric]').evaluateAll(elements =>
        elements.filter(el=>{const r=el.getBoundingClientRect();return r.left < -1 || r.right > innerWidth + 1;})
          .map(el=>el.dataset.supplierMetric));
      assert.deepEqual(outside, [], '手机视窗应能完整显示每项指标');
      await metric(owned, 'shipping').click();
      const queue = page.locator('[data-supplier-metric-detail="shipping"]');
      await queue.locator('[data-supplier-task="' + owned.task + '"]').click();
      await page.getByText('货款资料读取失败。可继续登记物流。', {exact:true}).waitFor();
      assert.deepEqual([...failedReads].sort(), financePaths.slice().sort());
      await page.locator('#unified-carrier').selectOption({label:'UPS'});
      await page.locator('#unified-tracking').fill('UPS-' + owned.sku);
      await write(page, page.locator('[data-unified-submit="ship"]'), '/supplier-tasks/' + owned.task + '/action');
      // A supplier returns to the same dashboard after saving, without reloading the page.
      await metric(owned, 'shippedToday').locator('strong').filter({hasText:/1\s*单/}).waitFor();
      await page.locator('#close-drawer').click();
      await metricCount(owned, 'shipping', 0, 0);
      await metricCount(owned, 'shippedToday', 1, 2);
      await metricCount(owned, 'shippedMonth', 1, 2);
      await metricCount(owned, 'inTransit', 1);
      await metricCount(owned, 'deliveredMonth', 0);
      await detail(owned, 'shippedToday', [owned.orderNo, owned.sku, 'UPS-' + owned.sku]);
      await page.unroute(financeRequest);
      await overview(owned);
      assert.equal(await metric(owned, 'receivable').count(), 1);
      console.log('财务及结算读取同时返回 503 时，自营首页仍可查待发并从手机提交物流；财务读取恢复后待收指标正常显示。');
      await overview(partner);
      await metricCount(partner, 'shippedToday', 0, 0);
      await taskAction(owned, ops, {action:'ship', carrier:'UPS', trackingNo:'CORRECTED-' + owned.sku});
      await overview(owned);
      await metricCount(owned, 'shippedToday', 1, 2);
      await metricCount(owned, 'shippedMonth', 1, 2);
      await detail(owned, 'shippedToday', [owned.orderNo, 'CORRECTED-' + owned.sku]);
      await page.setViewportSize({width:1280,height:720});
    }
    for (const no of new Set(vendors.map(v => v.orderNo))) await ops('orders/' + no + '/actions/delivery', {});
    for (const vendor of vendors) await overview(vendor);
    await metricCount(owned, 'inTransit', 0);
    await metricCount(owned, 'deliveredMonth', 1);
    await metricCount(owned, 'shippedToday', 1, 2);
    await metricCount(owned, 'shippedMonth', 1, 2);
    await detail(owned, 'deliveredMonth', [owned.orderNo, owned.sku]);
    console.log('手机首页完成自营 1 单 2 件发货，外部同单供货方当日仍为 0；更正运单后件数保持，签收移出在途。');
    await detail(owned, 'inventory', [owned.sku, /9\.00/]);
    await detail(owned, 'margin', [owned.orderNo, owned.sku, /16\.00/, /6\.00/, /10\.00/]);
    await detail(owned, 'receivable', [owned.orderNo, /19\.00/]);
    for (const [key,reason] of [['inventory',/外部系统/],['margin',/成本待补/]]) {
      const unknown=await metric(ownExternal, key).innerText();
      assert.match(unknown, /—/);
      assert.match(unknown, reason);
      assert.doesNotMatch(unknown, /0\.00/);
    }
    await detail(ownExternal, 'margin', [ownExternal.orderNo, ownExternal.sku, /18\.00/, /成本待补/]);
    await detail(partner, 'claimable', [partner.orderNo, /24\.00/]);
    await detail(partnerPlatform, 'claimable', [partnerPlatform.orderNo, /25\.00/]);
    const partnerBatch = await pay(partner);
    await overview(partner);
    await detail(partner, 'receipts', [partnerBatch, /24\.00/]);
    await metric(partner, 'receipts').click();
    const receiptLink = partner.page.locator('[data-supplier-metric-detail="receipts"]')
      .getByRole('button', {name:'查看 / 确认到账'});
    await receiptLink.click();
    await partner.page.locator('#settlement-detail').getByText('BANK-' + partner.sku, {exact:false}).first().waitFor();
    await partner.page.locator('#close-drawer').click();
    const ownBatch = 'supplier-settlements/' + await pay(owned);
    await overview(owned);
    await detail(owned, 'margin', [owned.orderNo, /10\.00/]);
    await detail(owned, 'receivable', [/19\.00/]);
    const original = (await owned.api(ownBatch)).payments[0];
    async function paymentAction(actor, paymentId, action) {
      const {batch, payments} = await actor(ownBatch);
      const payment = payments.find(p => p.id === paymentId);
      await actor(ownBatch + '/action', {...action, paymentId, paymentVersion:payment.version, version:batch.version});
    }
    await paymentAction(owned.api, original.id, {action:'issue', receivedAmount:7, note:'银行实收 7 美元'});
    const returnProof = await finance(ownBatch + '/proof?payment=' + encodeURIComponent(original.id), proof('bank-return'));
    await paymentAction(finance, original.id, {action:'review_receipt', outcome:'return', returnAmount:12,
      returnReference:'RETURN-12', proofs:[returnProof], note:'余款 12 美元已退回'});
    await overview(owned);
    await detail(owned, 'receivable', [/12\.00/]);
    await detail(owned, 'margin', [owned.orderNo, /10\.00/]);
    const repaid = await finance(ownBatch + '/proof', proof('bank-repay'));
    await finance(ownBatch + '/action', {action:'pay', amount:12, replacesPaymentId:original.id, proofs:[repaid],
      reference:'REPAY-12', requestId:randomUUID(), version:(await finance(ownBatch)).batch.version});
    const replacement = (await owned.api(ownBatch)).payments.find(p => p.reference === 'REPAY-12');
    await paymentAction(owned.api, replacement.id, {action:'confirm', note:'已收妥'});
    await overview(owned);
    await detail(owned, 'margin', [owned.orderNo, /10\.00/]);
    const final = (await owned.api(ownBatch)).batch;
    assert.deepEqual([final.paid_cents, final.remaining_cents, final.confirmed_cents], [1900, 0, 1900]);
    console.log('自营单供货收入 16、成本 6、商品毛利 10；应收 19，实收 7 后退回并重付 12，最终收到 19 美元。');
    for (const vendor of vendors) {
      await go(vendor.page, '财务中心');
      const other = vendors.find(v => v.id !== vendor.id);
      await vendor.api('suppliers/performance?supplierId=' + encodeURIComponent(other.id), undefined, 403);
      const tabs = vendor.page.locator('[data-settlement-tab]');
      await tabs.first().waitFor();
      const earnings = vendor.page.locator('[data-settlement-tab="earnings"]');
      assert.equal(await earnings.count(), vendor.type === 'self_operated' ? 1 : 0);
      if (vendor.type === 'self_operated') {
        await earnings.click();
        const center = vendor.page.locator('#supplier-earnings');
        await center.getByRole('heading').filter({hasText:vendor.sku}).waitFor();
        const content = await center.innerText();
        assert(content.includes(vendor.orderNo));
        assert.match(content, vendor.mode === 'platform' ? /10\.00/ : /成本待补/);
        ownOnly(vendor, content);
        if (vendor === owned) {
          const selector = vendor.page.locator('#supplier-earnings-month');
          await selector.fill('2000-01');
          await center.locator('[data-supplier-record-count]').filter({hasText:/0\s*笔经营记录/}).waitFor();
          assert(!(await center.innerText()).includes(vendor.orderNo));
          await selector.fill(date.slice(0, 7));
          await center.getByRole('heading').filter({hasText:vendor.sku}).waitFor();
        }
      }
      await vendor.page.locator('[data-settlement-tab="payments"]').click();
      if (vendor === partner || vendor === owned) {
        await vendor.page.getByText('BANK-' + vendor.sku, {exact:true}).waitFor();
      }
      assert.equal(await vendor.page.locator('[data-company-goods-margin]').count(), 0);
      await vendor.api('reports/company-goods-margin', undefined, 403);
    }
    const fp = await browser.newPage({locale:'zh-CN'});
    assert((await fp.request.post(origin + '/api/login', {data:{username:'finance', password}})).ok());
    await fp.goto(origin);
    await go(fp, '利润报表');
    await fp.locator('#date-mode').selectOption('all');
    await fp.locator('[data-company-goods-margin]').click();
    const totals = fp.locator('[data-margin-totals]');
    await totals.waitFor();
    const field = (host, name) => host.locator('[data-margin-field="' + name + '"]').innerText();
    assert.equal(await field(totals, 'salesCents'), '$120.00');
    assert.equal(await field(totals, 'internalCents'), '$34.00');
    assert.equal(await field(totals, 'externalCostCents'), '$46.00');
    assert.equal(await field(totals, 'marginCents'), '待核对');
    for (const [vendor, expected] of [[owned, '$24.00'], [partner, '$8.00'], [ownExternal, '待核对'], [partnerPlatform, '$6.00']]) {
      const line = fp.locator('[data-company-margin-row]').filter({hasText:vendor.sku});
      await line.locator('summary').click();
      assert.equal(await field(line, 'marginCents'), expected);
      assert.equal(await field(line, 'internalCents'), vendor.type === 'self_operated' ? '$' + (2 * vendor.unit).toFixed(2) : '$0.00');
      assert.equal(await field(line, 'externalCostCents'), vendor.type === 'external' ? '$' + (2 * vendor.unit).toFixed(2) : '$0.00');
      assert.equal(await field(line, 'selfCostCents'), vendor === owned ? '$6.00' : vendor === ownExternal ? '待核对' : '$0.00');
      assert.equal(await line.locator('[data-order-detail]').getAttribute('data-order-detail'), vendor.orderNo);
    }
    const trackedOrder = fp.locator('[data-company-margin-row]').filter({hasText:owned.sku});
    await trackedOrder.getByRole('button', {name:'查看原订单'}).click();
    await fp.locator('#drawer-title').filter({hasText:owned.orderNo}).waitFor();
    console.log('财务对外商品收入 120、外部供货成本 46、内部供货额抵消 34；自营外部库存缺少成本，总毛利待核对。');
    async function externalStockHistory(vendor) {
      await go(vendor.page, '库存管理');
      await vendor.page.getByText(/平台尚未同步实物数量和库存货值/).waitFor();
      assert.equal(await vendor.page.locator('#supplier-valued-inventory').count(), 0);
      const history = vendor.page.locator('details.supplier-stock-history');
      const table = history.locator('table');
      assert.equal(await table.isVisible(), false);
      await history.locator('summary').click();
      await table.waitFor();
      const headings = await table.locator('thead th').allInnerTexts();
      for (const label of ['当前现存','当前可用','库存货值','建议补货','状态']) assert(!headings.includes(label));
      ownOnly(vendor, await table.innerText());
      return table;
    }
    for (const vendor of vendors) {
      if (vendor.mode === 'external') {
        const table = await externalStockHistory(vendor);
        assert.equal(await table.locator('tbody tr').filter({hasText:vendor.sku}).count(), 0);
      } else {
        await go(vendor.page, '库存管理');
        const table = vendor.page.locator('#supplier-valued-inventory table');
        const stock = await readRow(table, vendor.sku);
        assert.deepEqual([stock['当前现存'], stock['当前可用'], stock['移动平均成本'], stock['库存货值']],
          ['3', '3', '$3.00', '$9.00']);
        ownOnly(vendor, await table.innerText());
      }
    }
    const account = (await admin('suppliers')).accounts.find(a => a.id === partnerPlatform.id);
    await admin('suppliers/' + account.id + '/account', {version:account.version, inventoryMode:'external'});
    assert((await partnerPlatform.page.request.post(origin + '/api/login', {data:{username:partnerPlatform.username, password}})).ok());
    const retained = await readRow(await externalStockHistory(partnerPlatform), partnerPlatform.sku);
    assert.deepEqual([retained['累计入库'], retained['累计出库'], retained['台账结余']], ['5', '2', '3']);
    console.log('两类平台库存账号均显示在库 3、货值 9 美元；切换外部系统后原收发 5 / 2 留在历史台账。');
    assert.deepEqual(browserErrors, []);
  } finally { await browser.close(); }
}

runLocalSite(run).then(() => console.log('PASS supplier business overview: four account/mode combinations, split orders, earnings and settlements'))
  .catch(error => {console.error(error); process.exitCode = 1;});
