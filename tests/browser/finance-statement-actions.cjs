const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {seedCases} = require('../statement-reversal-journey.test.cjs');
const {go,write} = require('./workspace-helpers.cjs');

async function run(origin,password,root) {
  const db = new DatabaseSync(join(root,'db','profitflow.db'));
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  try {
    const data = JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const {old,correct,target,refund} = seedCases(db,data);
    async function account(username) {
      const page = await browser.newPage();
      page.setDefaultTimeout(6500);
      assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
      await page.goto(origin);
      return page;
    }
    const finance = await account('finance'), buyer = await account('distributor');
    async function allDates(page,menu) {
      await go(page,menu);
      await page.locator('#date-mode').selectOption('all');
    }
    async function review(action,no,fields={}) {
      await allDates(finance,'收款对账');
      const key = fields.reference ? '[data-key="refund:1"]' : '';
      const button = finance.locator('[data-statement-action="'+action+'"][data-no="'+no+'"]'+key).first();
      await button.click();
      if (fields.source) {
        await finance.locator('#statement-source').selectOption(fields.source);
        assert.equal(Number(await finance.locator('#statement-amount').inputValue()),6.5);
      }
      if (fields.reference) await finance.locator('#statement-reference').fill(fields.reference);
      if (action!=='confirm') {
        await finance.locator('#statement-evidence').fill('QA-'+action+'-'+no);
        await finance.locator('#statement-reason').fill('逐笔核对原单和收付款凭证');
      }
      await write(finance,finance.locator('[data-save-statement="'+action+'"]'),'/finance/statement-review');
      await finance.locator('#action-drawer.show').waitFor({state:'hidden'});
    }
    async function checkBoth(source,no,amount,status) {
      for (const [page,menu] of [[finance,'异常与审计'],[buyer,'分销商往来账']]) {
        await allDates(page,menu);
        const rows = page.locator('#workspace-content tbody tr').filter({hasText:no}).filter({hasText:source}).filter({hasText:amount});
        await rows.filter({hasText:status}).first().waitFor();
      }
    }
    await review('source',target,{source:old});
    await checkBoth(old,target,'$6.50','待对账');
    await review('confirm',target);
    await checkBoth(old,target,'$6.50','已对账');
    await review('reverse',target);
    await review('source',target,{source:correct});
    await review('confirm',target);
    await checkBoth(correct,target,'$6.50','已对账');
    await review('reverse',refund);
    await review('reference',refund,{reference:'R9-BANK-B'});
    await review('confirm',refund);
    for (const ref of ['R9-BANK-A','R9-BANK-B']) await checkBoth(ref,refund,'$10.00','已对账');
  } finally { await browser.close(); db.close(); }
}
runLocalSite(run).then(()=>console.log('PASS statement actions: both workspaces retain $6.50 allocation and two $10.00 transfers'))
  .catch(error=>{console.error(error);process.exitCode=1;});
