const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {setupCodSite} = require('../helpers/cod-site.cjs');
const {go,write} = require('./workspace-helpers.cjs');

async function run(origin,password) {
  const site = await setupCodSite(origin,password);
  await site.stock('QA-OPEN',5);
  const no = await site.create('QA-CANCEL',30);
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  async function open(username) {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
    await page.goto(origin);
    return page;
  }
  const button = (page,key)=>page.locator('[data-'+key+'="'+no+'"]').first();
  try {
    const buyer=await open('distributor'), ops=await open('operations'), finance=await open('finance');
    async function request() {
      await go(buyer,'我的订单');
      await button(buyer,'request-cancel').click();
      await buyer.locator('#cancel-request-reason').fill('客户取消采购');
      await write(buyer,button(buyer,'submit-cancel-request'),'/request_cancel');
    }
    for (const decision of ['reject','approve']) {
      await request();
      await go(ops,'订单管理');
      await button(ops,'review-cancel').click();
      await ops.locator('#cancel-review-note').fill('核对客户原始来款');
      await write(ops,ops.locator('[data-cancel-decision="'+decision+'"]'),'/decide_cancel');
    }
    for (const [amount,ref] of [[12,'QA-REFUND-1'],[18,'QA-REFUND-2']]) {
      await go(ops,'订单管理');
      await button(ops,'cancel-refund').click();
      assert.equal(Number(await ops.locator('#cancel-refund-amount').inputValue()),amount===12?30:18);
      await ops.locator('#cancel-refund-amount').fill(String(amount));
      await ops.locator('#cancel-refund-reference').fill(ref);
      await ops.locator('#cancel-refund-voucher').fill(ref+'.pdf');
      if (amount===12) {
        const [rejected]=await Promise.all([ops.waitForResponse(r=>r.url().endsWith('/cancel_refund')),button(ops,'complete-cancel-refund').click()]);
        assert.equal(rejected.status(),422);
        assert.equal(await ops.locator('#cancel-refund-reference').inputValue(),ref);
      }
      await ops.locator('#cancel-refund-note').fill('根据银行凭证分两笔原路退回');
      await write(ops,button(ops,'complete-cancel-refund'),'/cancel_refund');
      await go(buyer,'分销商往来账');
      const row=buyer.getByRole('row').filter({hasText:ref});
      await row.filter({hasText:'$'+amount+'.00'}).first().waitFor();
    }
    await go(finance,'收款对账');
    await write(finance,button(finance,'finance-cancel'),'/finance_cancel_reconcile');
    for (const [page,menu] of [[finance,'收款对账'],[buyer,'分销商往来账']]) {
      await go(page,menu);
      const text=await page.locator('#workspace-content').innerText();
      assert(text.includes(no) && text.includes('已对账'));
    }
    assert.equal((await site.read(no)).cancellationRefundedAmount,30);
    assert.equal(await site.available(),5);
  } finally { await browser.close(); }
}
runLocalSite(run).then(()=>console.log('PASS cancellation rejection, approval, $12 + $18 refunds and finance reconciliation'))
  .catch(error=>{console.error(error);process.exitCode=1;});
