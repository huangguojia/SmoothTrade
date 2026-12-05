const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,signIn}=require('../helpers/local-site.cjs');
const {go}=require('./workspace-helpers.cjs');

async function run(origin,password){
  const ops=await signIn(origin,'operations',password),parent=await signIn(origin,'distributor',password);
  const parentId=(await parent('session')).user.distributorId;
  await ops('channels',{action:'enable_portal',parentId,requestId:randomUUID()});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    const a=await browser.newPage({locale:'zh-CN'});
    // Validate the copy button without touching the workstation's clipboard.
    await a.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copiedLogin=value;}}}));
    await a.request.post(origin+'/api/login',{data:{username:'distributor',password}});
    await a.goto(origin);await go(a,'创建下级');
    const form=a.locator('form[data-channel-action=create_child]'),card=a.locator('.child-create-card');
    await form.waitFor();assert.equal(await form.locator('[name=password]').count(),0);
    for(const width of [1440,390]){
      await a.setViewportSize({width,height:900});
      assert(await card.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    }
    const email='New.User@example.test',normalized=email.toLowerCase();
    await form.getByLabel('登录邮箱').fill(email);await form.getByLabel('初始充值',{exact:false}).fill('7.25');
    await form.getByRole('button',{name:'创建账号'}).click();
    assert(await form.locator('[name=reference]').evaluate(el=>el.validity.valueMissing));
    await form.locator('[name=reference]').fill('UI-OPEN-725');await form.locator('[name=voucher]').fill('UI-RECEIPT');
    // Lose the first response after the server commits. The retry must deliver the original credentials.
    await a.route('**/api/channels',async route=>{assert((await route.fetch()).ok());await route.abort();},{times:1});
    await form.getByRole('button',{name:'创建账号'}).click();await form.locator('[role=status]:not(:empty)').waitFor();
    await form.getByRole('button',{name:'创建账号'}).click();
    await card.getByRole('heading',{name:'下级账号已创建'}).waitFor();
    const generated=await card.getByLabel('初始密码').inputValue();
    assert.equal(await card.getByLabel('登录邮箱').inputValue(),normalized);
    await card.getByRole('button',{name:'复制登录信息'}).click();
    await card.getByText('登录信息已复制').waitFor();
    assert((await a.evaluate(()=>window.copiedLogin))===normalized+'\n'+generated);
    const b=await browser.newPage();await b.goto(origin);
    await b.locator('#login-username').fill(normalized);await b.locator('#login-password').fill(generated);
    await b.locator('#login-form button[type=submit]').click();
    await b.locator('#role-nav').getByRole('button',{name:'我的充值',exact:true}).click();
    await b.getByText('$7.25',{exact:true}).first().waitFor();
    assert.equal(await b.locator('#role-nav').getByRole('button',{name:'创建下级',exact:true}).count(),0);
    await a.locator('#channel-panel [data-channel-portal-page="14"]').click();
    const row=a.locator('[data-managed-list] tr').filter({hasText:normalized});
    await row.waitFor();
    assert.equal(await a.getByLabel('初始密码').count(),0);
    await row.getByRole('button',{name:'密码管理'}).click();
    const key=a.locator('[data-managed-password]');
    await key.getByRole('button',{name:'查看当前密码'}).click();
    const displayed=key.getByLabel('系统生成的密码');
    await displayed.waitFor();assert((await displayed.inputValue())===generated);
    await key.getByRole('button',{name:'隐藏密码'}).click();assert.equal(await displayed.inputValue(),'');
    const d=await parent('channels');assert.equal(d.links.length,1);assert.equal(d.childWallets[0].entries.length,1);
    await a.locator('#channel-panel [data-channel-portal-page="8"]').click();await form.waitFor();
    await form.getByLabel('登录邮箱').fill(normalized);await form.getByRole('button',{name:'创建账号'}).click();
    await form.getByText('该登录账号已存在或已有绑定申请').waitFor();
    assert.equal(await form.getByLabel('登录邮箱').inputValue(),normalized);
    await a.reload();assert.equal(await a.getByLabel('初始密码').count(),0);
    console.log('PASS desktop and mobile child creation, login, copy, receipt, retry and duplicate handling');
  }finally{await browser.close();}
}
runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
