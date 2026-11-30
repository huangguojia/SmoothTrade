const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {runLocalSite,signIn} = require('../helpers/local-site.cjs');
const {go} = require('./workspace-helpers.cjs');

async function run(origin,password,root) {
  const db = new DatabaseSync(join(root,'db','profitflow.db'));
  try {
    const state=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const customer=state.customers[0];
    state.skus=[{sku:'001',category:'Books',currency:'USD',channel1:3}];
    state.categories=['Books'];state.assignedCategories=['Books'];
    const sample=(orderNo,date,channel,endClientKey)=>({orderNo,date,channel,endClientKey,sku:'001',qty:1,
      distributor:customer.name,distributorPrice:10,operationFeeSnapshot:0,logisticsFeeSnapshot:0,
      orderReviewStatus:'已确认',paymentStatus:'已付款',paidAmount:10,paymentReview:'approved',
      purchasePriceSnapshot:3,purchasePriceSource:'sku_purchase_price_locked',fulfillmentStatus:'已签收'});
    state.orders=[sample('NOV-1','2026-11-01','线下','C1'),sample('NOV-2','2026-11-30','线下','C1'),
      sample('NOV-3','2026-11-30','网店','C2'),sample('NOV-4','2026-11-30','',''),
      sample('DEC-1','2026-12-01','线下','C3')];
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(state));
  } finally {db.close();}
  const finance=await signIn(origin,'finance',password);
  const november=await finance('reports/attribution?from=2026-11-01&to=2026-11-30');
  assert.deepEqual([november.repeatRate,november.buckets.length],[0.5,3]);
  const december=await finance('reports/attribution?from=2026-12-01&to=2026-12-31');
  assert.deepEqual([december.buckets.length,december.buckets[0].orders,december.repeatRate],[1,1,0]);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try {
    const p=await browser.newPage({locale:'zh-CN'});p.setDefaultTimeout(8000);
    assert((await p.request.post(origin+'/api/login',{data:{username:'finance',password}})).ok());
    await p.goto(origin);await go(p,'利润报表');
    await p.locator('#date-mode').selectOption('range');
    await p.locator('#date-start').fill('2026-11-01');await p.locator('#date-end').fill('2026-11-30');
    await p.locator('[data-finance-attribution]').click();
    const host=p.locator('#channel-attribution');
    await host.getByText(/复购率 50.00%/).waitFor();
    await host.locator('select').selectOption({label:'线下'});
    assert((await host.locator('[data-repeat]').innerText()).includes('100.00%'));
    const cells=await host.locator('tbody td').allTextContents();
    assert.deepEqual(cells,['线下','2','20','14','1','1']);
    const [file]=await Promise.all([p.waitForEvent('download'),host.locator('[data-download-attribution]').click()]);
    const csv=await readFile(await file.path(),'utf8');
    assert.equal(csv.trim().split(/\r?\n/).length,2);
    assert(csv.includes('"线下","2","20","14","1","1"'));
    await host.locator('summary').click();
    const sourceOrders=host.locator('[data-attribution-orders] button');
    assert.deepEqual((await sourceOrders.allTextContents()).sort(),['NOV-1','NOV-2']);
    await host.getByRole('button',{name:'NOV-1',exact:true}).click();
    await p.locator('#drawer-title').filter({hasText:'NOV-1'}).waitFor();
    console.log('FI04 财务十一月渠道、应收、利润、客户、复购',JSON.stringify(cells),'十二月订单数',december.buckets[0].orders);
  } finally {await browser.close();}
}
runLocalSite(run).then(()=>console.log('PASS date-filtered financial attribution, repeat buyers and filtered CSV'))
  .catch(e=>{console.error(e);process.exitCode=1;});
