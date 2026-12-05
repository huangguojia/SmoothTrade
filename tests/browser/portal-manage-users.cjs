const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,signIn,grantCustomerCategories}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,dollar}=require('./workspace-helpers.cjs');

async function acceptManagement(origin,password,logins,expected){
  const parent=await signIn(origin,'distributor',password),finance=await signIn(origin,'finance',password);
  const before=await parent('channels'),opening=before.childWallets.map(w=>w.available);
  assert.deepEqual(before.links.map(l=>l.child),['二级甲','二级乙','二级丙']);
  if(expected)assert.deepEqual(opening,expected);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    const a=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:920}});a.setDefaultTimeout(10000);
    assert((await a.request.post(origin+'/api/login',{data:{username:'distributor',password}})).ok());
    await a.goto(origin);await go(a,'管理下级');
    const list=a.locator('[data-managed-list]'),detail=a.locator('[data-managed-detail]'),search=a.getByLabel('搜索下级');
    const row=id=>list.locator('tr').filter({has:a.locator('[data-child="'+id+'"]')});
    const act=(id,kind)=>row(id).locator('[data-manage="'+kind+'"]').click();
    async function submit(action){
      const f=detail.locator('[data-channel-action="'+action+'"]'),el=await f.elementHandle();
      const [res]=await Promise.all([a.waitForResponse(r=>r.url().endsWith('/api/channels')&&r.request().method()==='POST'),f.getByRole('button').click()]);
      assert(res.ok(),(await res.json()).error);await a.waitForFunction(el=>!el.isConnected,el);
    }
    await list.locator('tbody tr').first().waitFor();assert.equal(await list.locator('tbody tr').count(),3);
    await search.fill('missing@example.test');await list.getByText('匹配账号 0 个').waitFor();
    for(const [i,l] of before.links.entries()){
      const id=l.childId,pass=logins[l.account]||password,child=await signIn(origin,l.account,pass);
      const other=before.links[(i+1)%3],sibling=await signIn(origin,other.account,logins[other.account]||password);
      await search.fill((l.email||l.account).toUpperCase());
      assert(await row(id).isVisible());
      await search.fill(l.child);assert.equal(await list.locator('tbody tr').count(),1);
      await row(id).getByText(dollar(opening[i]/100),{exact:true}).waitFor();
      await act(id,'topup');const topup=detail.locator('[data-channel-action=child_topup]');
      const amount=i+1,reference='UAT-MANAGE-'+randomUUID();
      await topup.locator('[name=amount]').fill(String(amount));await topup.locator('[name=reference]').fill(reference);
      await topup.locator('[name=voucher]').fill('UAT-MANAGE-'+amount);await submit('child_topup');
      await row(id).getByText(dollar(opening[i]/100+amount),{exact:true}).waitFor();
      await act(id,'history');await detail.getByText(reference,{exact:true}).waitFor();
      const sold=before.sales.filter(s=>s.childId===id),orderNos=new Set(sold.map(s=>s.orderNo));
      const flows=before.walletEntries.filter(e=>orderNos.has(e.orderNo)&&['receipt','repay'].includes(e.kind));
      for(const e of flows)await detail.getByText(e.reference,{exact:true}).first().waitFor();
      if(flows.length){
        await detail.getByRole('button',{name:flows[0].orderNo,exact:true}).first().click();
        await a.locator('#action-drawer.show #drawer-title').filter({hasText:flows[0].orderNo}).waitFor();
        await a.locator('#close-drawer').click();
      }
      const sku=i===1?'CH-B':'CH-A';
      await act(id,'price');const f=detail.locator('[data-channel-action=price]');
      assert.equal(await f.locator('[name=childId]').inputValue(),id);
      await f.locator('[name=target]').selectOption(JSON.stringify(['sku',sku,'USD']));
      await f.locator('[name=add]').fill(String(5+i));await submit('price');
      const updated=await parent('channels'),rule=updated.rules.find(r=>r.childId===id && r.key===sku && r.scope==='sku');
      assert.equal(rule.add,5+i);
      assert.equal((await child('state')).state.skus.find(s=>s.sku===sku).customerPrice,updated.products.find(p=>p.sku===sku).base+5+i);
      await act(id,'status');await submit('child_status');await row(id).getByText('已停用',{exact:true}).waitFor();
      assert(await row(id).getByRole('button',{name:'充值',exact:true}).isDisabled());
      await child('session',undefined,401);await sibling('session');
      const login=await a.request.post(origin+'/api/login',{data:{username:l.account,password:pass}});
      assert.equal(login.status(),401);
      await act(id,'history');await detail.getByText(reference,{exact:true}).waitFor();
      await act(id,'status');await submit('child_status');await row(id).getByText('正常',{exact:true}).waitFor();
      const restored=await signIn(origin,l.account,pass);
      const w=(await restored('channels')).childWallets[0];assert.equal(w.available,opening[i]+amount*100);
      assert.equal(w.entries.filter(e=>e.reference===reference).length,1);
    }
    await go(a,'管理下级');await list.locator('tbody tr').first().waitFor();
    await a.setViewportSize({width:390,height:844});
    assert(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    for(const l of before.links)assert(await row(l.childId).getByRole('button',{name:'查看流水'}).isVisible());
    for(const api of [parent,finance]){
      const d=await api('channels');
      assert.deepEqual(d.childWallets.map(w=>w.available),opening.map((v,i)=>v+(i+1)*100));
      assert.deepEqual(d.wallets,before.wallets);
      assert(d.links.every(l=>l.status==='正常'));
      for(const [i,l] of before.links.entries()){
        const sku=i===1?'CH-B':'CH-A';
        assert.equal(d.rules.find(r=>r.childId===l.childId && r.scope==='sku' && r.key===sku).add,5+i);
      }
    }
    assert.deepEqual((await parent('channels')).sales,before.sales);
    console.log('PASS Manage Users',JSON.stringify({opening,closing:opening.map((v,i)=>v+(i+1)*100),platform:before.wallets[0].available,orders:before.sales.length}));
  }finally{await browser.close();}
}
module.exports={acceptManagement};
if(require.main===module)runLocalSite(async(origin,password)=>{
  const {admin,ops,a,post}=await setup(origin,password);
  for(const [name,account,category] of [['二级乙','channel.child.b','外部货盘'],['二级丙','channel.child.c','国内货盘']]){
    const {customer}=await admin('customers',{account,name,password,contact:account+'@example.test'});await grantCustomerCategories(admin,customer,[category]);
    await post(a,'propose',{account});const {id}=(await ops('channels')).requests.at(-1);
    await post(ops,'approve_link',{id});await post(admin,'activate',{id});
  }
  await acceptManagement(origin,password,{},[0,0,0]);
}).catch(e=>{console.error(e);process.exitCode=1;});
