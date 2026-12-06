const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {runLocalSite}=require('../helpers/local-site.cjs');
const {journey}=require('../channel-distribution-journey.test.cjs');
const {openHistoricalEarnings}=require('./parent-earnings-helpers.cjs');

async function check({origin,password,first,child}){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const errors=[];
  async function pageFor(username){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
    page.setDefaultTimeout(6500);
    page.on('pageerror',error=>errors.push(error.message));
    assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
    await page.goto(origin);
    return page;
  }
  async function go(p,name){await p.locator('#role-nav').getByRole('button',{name,exact:true}).click();}
  async function commit(p,form){
    const original=await form.elementHandle();
    const pending=p.waitForResponse(r=>r.url().endsWith('/api/channels')&&r.request().method()==='POST');
    await form.getByRole('button').click();
    const res=await pending;assert(res.ok(),JSON.stringify(await res.json()));
    await p.waitForFunction(el=>!el.isConnected || el.closest('#action-drawer:not(.show)'),original);
  }
  try{
    const [a,b,ops,finance]=await Promise.all(['distributor',child.account,'operations','finance'].map(pageFor));
    await go(a,'管理下级');
    await a.locator('#channel-panel').getByText(child.name,{exact:true}).waitFor();
    await go(a,'下级价格总览');
    await a.getByRole('row').filter({has:a.getByRole('cell',{name:'CH-B',exact:true})}).locator('[data-adjust-child="'+child.id+'"]').click();
    const price=a.locator('[data-managed-price-editor] form').first();
    await price.locator('[name=unitPrice]').fill('14');
    await commit(a,price);
    await go(a,'渠道收益');
    await openHistoricalEarnings(a);
    await a.locator('#channel-panel').getByText(first,{exact:true}).first().waitFor();
    assert(!(await a.locator('#workspace-content').innerText()).includes('Private Recipient'));
    await go(b,'商品与价格');
    assert.equal(await b.locator('#role-nav').getByRole('button',{name:'渠道收益',exact:true}).count(),0);
    await go(b,'我的订单');
    await b.locator('[data-channel-order="'+first+'"]').click();
    const goods=b.locator('form[data-channel-action=refund]').filter({has:b.locator('input[value="goods"]')});
    await goods.locator('[name=sku]').selectOption('CH-B');await goods.locator('[name=qty]').fill('1');await goods.locator('[name=reason]').fill('退回余货');
    await commit(b,goods);
    await go(ops,'订单管理');await ops.locator('[data-channel-review]').click();
    const approve=ops.locator('[data-channel-action=approve_refund]');
    await commit(ops,approve);
    await go(finance,'渠道收益结算');
    const post=finance.locator('[data-channel-action=post_refund]');
    await post.locator('[name=reference]').fill('CH-BROWSER-REFUND');
    await post.locator('[name=voucher]').fill('BANK-UI-REFUND');
    await commit(finance,post);
    await go(b,'分销商往来账');
    // A fresh session reads the posted transfer, including the original order and locked USD amount.
    await b.reload();await go(b,'分销商往来账');
    const row=b.locator('tr').filter({hasText:'CH-BROWSER-REFUND'});
    await row.waitFor();assert.match(await row.innerText(),/12\.00/);assert((await row.innerText()).includes(first));
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
runLocalSite((origin,password,root)=>journey(origin,password,root,check)).then(()=>console.log('PASS channel workspaces and refund controls in Chromium')).catch(e=>{console.error(e);process.exitCode=1;});
