const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {seedCases} = require('../statement-reversal-journey.test.cjs');
const {runLocalSite,signIn,grantCustomerCategories} = require('../helpers/local-site.cjs');
const {prepare} = require('./all-workspaces.cjs');
const {go,write} = require('./workspace-helpers.cjs');

async function run(origin,password,root) {
  await prepare(origin,password,root);
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  async function open(username) {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
    await page.goto(origin);
    return page;
  }
  try {
    const ops = await open('operations'), supplier = await open('sup.split.external'), buyer = await open('distributor');
    async function compare(sku,name,cost,price) {
      for (const [page,menu,selector,amount] of [
        [ops,'SKU 管理','data-edit-sku',cost],[supplier,'商品与 SKU','data-supplier-product',cost],[buyer,'商品与价格','data-profit-add',price],
      ]) {
        await go(page,menu);
        const row = page.getByRole('row').filter({has:page.locator('['+selector+'="'+sku+'"]')});
        await row.getByText(name,{exact:true}).first().waitFor();
        await row.getByText(amount,{exact:true}).first().waitFor();
      }
    }
    await go(ops,'SKU 管理');
    await ops.locator('[data-new-sku]').click();
    await ops.locator('#new-sku-code').fill('OPS-CAT');
    await ops.locator('#new-sku-name').fill('标准装');
    await ops.locator('#new-sku-category').selectOption('乙类');
    await ops.locator('#new-sku-channel1').fill('7.25');
    await ops.locator('#new-sku-price').fill('14.50');
    await ops.locator('#new-sku-reason').fill('新增供货商品');
    await write(ops,ops.locator('[data-save-new-skus]'),'/skus/import');
    await compare('OPS-CAT','标准装','$7.25','$14.50');
    await ops.locator('[data-edit-sku="OPS-CAT"]').click();
    await ops.locator('#edit-sku-name').fill('标准装二版');
    await ops.locator('#edit-sku-price').fill('15.50');
    await ops.locator('#edit-sku-reason').fill('更新对外报价');
    await write(ops,ops.locator('[data-save-sku="OPS-CAT"]'),'/skus/import');
    await compare('OPS-CAT','标准装二版','$7.25','$15.50');
    const png = await ops.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;
      canvas.getContext('2d').fillRect(0,0,8,8);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await ops.locator('[data-sku-image="OPS-CAT"]').click();
    await ops.locator('#sku-image-file').setInputFiles({name:'标准装.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await write(ops,ops.locator('[data-save-sku-image]'),'/sku-images/OPS-CAT');
    await go(buyer,'商品与价格');
    await buyer.locator('[data-sku-image="OPS-CAT"]').click();
    await buyer.waitForFunction(()=>document.querySelector('.sku-image-preview img')?.naturalWidth>0);
    await go(ops,'SKU 管理');
    await ops.locator('[data-sku-image="OPS-CAT"]').click();
    await write(ops,ops.locator('[data-remove-sku-image]'),'/sku-images/OPS-CAT');
    await go(buyer,'商品与价格');
    await buyer.locator('[data-sku-image="OPS-CAT"]').click();
    assert.equal(await buyer.locator('.sku-image-preview img').count(),0);
    await go(ops,'SKU 管理');
    const csv='SKU,产品名称,品类,币种,采购价,默认分销价\r\nOPS-BOX,组合装,乙类,USD,9.75,19.50\r\nOPS-CNY,人民币商品,乙类,CNY,35,70';
    const [chooser] = await Promise.all([ops.waitForEvent('filechooser'),ops.locator('[data-import="sku"]').click()]);
    const [response] = await Promise.all([
      ops.waitForResponse(r=>r.url().endsWith('/skus/import') && r.request().method()==='POST'),
      chooser.setFiles({name:'采购货盘.csv',mimeType:'text/csv',buffer:Buffer.from(csv)}),
    ]);
    assert(response.ok(),await response.text());
    await compare('OPS-BOX','组合装','$9.75','$19.50');
    const parent = await signIn(origin,'distributor',password);
    const date = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
    const fxOrder = await parent('orders/actions/create',{order:{referenceNo:'QA-FX',date,recipientName:'Test Buyer',
      address1:'9 Main St',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items:[{sku:'OPS-CNY',qty:1}]}});
    const fxNo = fxOrder.orderNos[0], finance = await open('finance');
    const cache = new DatabaseSync(join(root,'db','profitflow.db'));
    try {cache.prepare('DELETE FROM fx_rate_cache WHERE pair=?').run('USD/CNY');} finally {cache.close();}
    await go(finance,'财务概览');
    await finance.locator('details').filter({has:finance.locator('#finance-order-fx')}).locator('summary').click();
    const form = finance.locator('#finance-order-fx');
    for(const [name,value] of Object.entries({order:fxNo,rate:'7',date,reference:'QA 银行报价'})) await form.locator('[name="'+name+'"]').fill(value);
    await write(finance,form.getByRole('button'),'/fx/order');
    await go(ops,'订单管理');
    await ops.locator('[data-review-order-open="'+fxNo+'"]').click();
    await ops.locator('#order-review-fx[data-rate="7"]').waitFor();
    assert.match(await ops.locator('#order-review-fx').innerText(),/QA 银行报价.*\$10\.00/s);

    const child = await open('audit.child');
    const admin = await signIn(origin,'admin',password);
    const {customer} = await admin('customers',{account:'qa.second',name:'第二采购商',password});
    await grantCustomerCategories(admin,customer,['乙类']);
    const ledger = new DatabaseSync(join(root,'db','profitflow.db'));
    const legacyOrders = db => JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload).orders.filter(o=>o.orderNo.startsWith('R9-'));
    let original;
    try {
      seedCases(ledger,JSON.parse(ledger.prepare('SELECT payload FROM business_state WHERE id=1').get().payload));
      original = legacyOrders(ledger);
    } finally {ledger.close();}
    await go(child,'我的订单');
    const orderNo = await child.locator('[data-order-detail]').first().getAttribute('data-order-detail');
    await go(ops,'订单管理');
    await ops.locator('#ops-order-search').fill(orderNo);
    const edit = ops.locator('[data-edit-operations-order="'+orderNo+'"]');
    await edit.click();
    await ops.locator('#ops-edit-referenceNo').fill('PAGE-CORRECTED');
    await ops.locator('#ops-edit-address1').fill('8 Test Avenue');
    await ops.locator('#ops-edit-reason').fill('按收件人要求更正地址');
    await write(ops,ops.locator('[data-save-operations-order]'),'/state/changes');
    for (const [page,menu] of [[ops,'订单管理'],[child,'我的订单']]) {
      await go(page,menu);
      const row = page.getByRole('row').filter({has:page.locator('[data-order-detail="'+orderNo+'"]')});
      await row.getByText('PAGE-CORRECTED',{exact:true}).waitFor();
      await page.locator('[data-order-detail="'+orderNo+'"]').first().click();
      const detail = page.locator('#drawer-content');
      assert((await detail.innerText()).includes('PAGE-CORRECTED'));
      assert((await detail.innerText()).includes('8 Test Avenue'));
    }
    async function importOrders(names,expectedStatus) {
      await go(ops,'订单管理');
      const date = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
      const lines = ['分销商订单号（选填）,订单日期,分销商（运营填写）,收件人,地址-1,城市名称,省/州,邮编,国家/地区,是否代收,SKU1,数量1',
        ...names.map(name=>['OPS-BATCH',date,name,'收件人','5 Test St','City','CA','90001','US','否','OPS-BOX',2].join(','))];
      const [chooser] = await Promise.all([ops.waitForEvent('filechooser'),ops.locator('[data-import="order"]').click()]);
      const [response] = await Promise.all([
        ops.waitForResponse(r=>r.url().endsWith('/operations_import')),
        chooser.setFiles({name:'运营订单.csv',mimeType:'text/csv',buffer:Buffer.from(lines.join('\n'))}),
      ]);
      const result = await response.json();
      assert.equal(response.status(),expectedStatus,JSON.stringify(result.error));
      return {result,body:response.request().postDataJSON()};
    }
    await importOrders(['Demo Distributor','页面验收二级'],403);
    const {result,body} = await importOrders(['Demo Distributor','第二采购商'],200);
    assert.equal(result.orderNos.length,2);
    const replay = await ops.evaluate(async body=>(await fetch('/api/orders/actions/operations_import',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    })).json(),body);
    assert.deepEqual(replay.orderNos,result.orderNos);
    const second = await open('qa.second');
    for (const [index,page] of [buyer,second].entries()) {
      await go(page,'我的订单');
      await page.locator('[data-order-detail="'+result.orderNos[index]+'"]').click();
      const detail=page.locator('#drawer-content');
      await detail.getByText('$39.00',{exact:true}).first().waitFor();
      assert.equal(await page.locator('[data-order-detail="'+result.orderNos[1-index]+'"]').count(),0);
    }
    const archive = new DatabaseSync(join(root,'db','profitflow.db'),{readOnly:true});
    try {assert.deepEqual(legacyOrders(archive),original);} finally {archive.close();}
  } finally { await browser.close(); }
}
runLocalSite(run,{serverPreload:require.resolve('../helpers/offline-fx-providers.cjs')}).then(()=>console.log('PASS operations UI SKU creation, change, CSV import and order correction across roles'))
  .catch(error=>{console.error(error);process.exitCode=1;});
