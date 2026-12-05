const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,signIn,grantCustomerCategories}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,dollar}=require('./workspace-helpers.cjs');

async function openManaged(page){
  if(page.viewportSize().width>720)return go(page,'管理下级');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#nav-toggle').click();
  await page.locator('#role-nav').getByRole('button',{name:'管理下级',exact:true}).click();
}

async function checkManagedScroll(browser,origin,password,childId){
  for(const [width,height,touch] of [[1280,600,false],[768,600,false],[390,640,true]]){
    const context=await browser.newContext({locale:'zh-CN',viewport:{width,height},isMobile:touch,hasTouch:touch});
    try{
      const page=await context.newPage();
      await page.request.post(origin+'/api/login',{data:{username:'distributor',password}});
      await page.goto(origin);await openManaged(page);
      const history=page.locator('[data-child="'+childId+'"][data-manage=history]');
      await page.locator('[data-child="'+childId+'"][data-manage=topup]').click();
      const identity=page.locator('.managed-identity h3');
      assert(await identity.evaluate(el=>{const rect=el.getBoundingClientRect();return el.contains(document.elementFromPoint(rect.left+4,rect.top+rect.height/2));}),'Recipient hidden at '+width);
      const totals=page.locator('.child-wallet-totals');
      assert.equal(await totals.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),touch?2:4);
      await history.click();
      const binding=page.locator('.managed-binding summary');
      const geometry=()=>page.evaluate(()=>{
        const rect=document.querySelector('.managed-binding summary').getBoundingClientRect();
        const work=document.querySelector('#workspace-content').getBoundingClientRect();
        return {bottom:rect.bottom,end:Math.min(innerHeight,work.bottom),fits:document.documentElement.scrollWidth<=innerWidth+1};
      });
      const start=await geometry();assert(start.fits,'Horizontal page overflow at '+width);
      const cdp=touch?await context.newCDPSession(page):null;
      async function scroll(down){
        const x=Math.floor(width*.75),y=Math.floor(height*.8);
        if(!touch){await page.mouse.move(x,y);await page.mouse.wheel(0,down?3000:-3000);return;}
        const startY=down?y:Math.floor(height*.3),step=down?-42:42;
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:startY}]});
        for(let i=1;i<=7;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:startY+i*step}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }
      let last=start;
      for(let i=0;i<15 && last.bottom>last.end+1;i++){
        await scroll(true);await page.waitForTimeout(90);last=await geometry();
      }
      assert(last.bottom<=last.end+1,'End unreachable at '+width+' '+JSON.stringify(last));
      await binding.click();assert(await page.locator('.managed-binding').evaluate(el=>el.open));
      await binding.click();
      const search=page.getByLabel('搜索下级');
      let visible=false;
      for(let i=0;i<15&&!visible;i++){
        await scroll(false);await page.waitForTimeout(90);
        visible=await search.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight && el===document.elementFromPoint(r.x+8,r.y+8);});
      }
      assert(visible,'Search unreachable at '+width);
      console.log('PASS wheel/touch',width,'×',height,'end',Math.round(start.bottom),'→',Math.round(last.bottom));
    }finally{await context.close();}
  }
}
async function acceptManagement(origin,password,logins,expected){
  const parent=await signIn(origin,'distributor',password),finance=await signIn(origin,'finance',password);
  const before=await parent('channels'),opening=before.childWallets.map(w=>w.available);
  assert.deepEqual(before.links.map(l=>l.child),['二级甲','二级乙','二级丙']);
  if(expected)assert.deepEqual(opening,expected);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  try{
    await checkManagedScroll(browser,origin,password,before.links.at(-1).childId);
    const a=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:920}});a.setDefaultTimeout(10000);
    await a.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{window.copiedKey=v;}}}));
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
      const amount=i+1;
      const identity=detail.locator('.managed-identity');
      assert.equal(await identity.locator('h3').innerText(),l.child);
      assert.equal(await identity.locator('bdi').innerText(),l.account);
      await identity.getByText('充值对象',{exact:true}).waitFor();
      assert.equal(await topup.locator('[name=childId]').inputValue(),id);
      assert.equal(await topup.locator('[name=reference],[name=voucher]').count(),0);
      const wallet=before.childWallets.find(w=>w.childId===id);
      const summary=detail.locator('.child-wallet-totals');
      assert.deepEqual(await summary.locator('dt').allTextContents(),['可用余额','累计充值','累计余额支付','累计退回余额']);
      assert.deepEqual(await summary.locator('dd').allTextContents(),[wallet.available,wallet.added,wallet.spent,wallet.returned].map(v=>dollar(v/100)));
      assert.equal(await detail.getByRole('columnheader',{name:'序号',exact:true}).count(),0);
      await topup.locator('[name=amount]').fill(String(amount));await submit('child_topup');
      await row(id).getByText(dollar(opening[i]/100+amount),{exact:true}).waitFor();
      assert.equal(await summary.locator('dd').first().innerText(),dollar(opening[i]/100+amount));
      const posted=(await child('channels')).childWallets[0].entries.at(-1),reference=posted.reference;
      assert.equal(reference,'BW-'+posted.id);
      const ledger=detail.locator('section.panel').filter({has:a.getByRole('heading',{name:'余额变动流水',exact:true})});
      const old=await topup.elementHandle();
      await ledger.locator('[data-refresh-table]').click();await a.waitForFunction(el=>!el.isConnected,old);
      assert.equal(await topup.locator('[name=childId]').inputValue(),id);
      await ledger.getByText(reference,{exact:true}).waitFor();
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
      await act(id,'price');
      await detail.getByRole('row').filter({has:a.getByRole('cell',{name:sku,exact:true})}).locator('[data-edit-price]').click();
      const f=a.locator('[data-managed-price-editor] form').first();
      assert.equal(await f.locator('[name=childId]').inputValue(),id);
      await f.locator('[name=unitPrice]').fill(String(before.products.find(p=>p.sku===sku).base+5+i));
      await f.getByRole('button',{name:'保存定价'}).click();await a.locator('#action-drawer.show').waitFor({state:'hidden'});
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
    for(const [i,l] of before.links.entries()){
      await act(l.childId,'password');
      const card=detail.locator('[data-managed-password]'),keyButton=name=>card.getByRole('button',{name,exact:true});
      await keyButton('生成新密码').waitFor();
      assert(await keyButton('查看当前密码').isHidden());
      await keyButton('生成新密码').click();await keyButton('取消').click();
      await keyButton('生成新密码').click();await keyButton('确认生成').click();
      const input=card.getByLabel('系统生成的密码');await input.waitFor();
      const generated=await input.inputValue();
      await keyButton('复制密码').click();assert(await a.evaluate(p=>window.copiedKey===p,generated));
      await keyButton('隐藏密码').click();assert.equal(await input.inputValue(),'');
      await detail.getByRole('button',{name:'返回名单'}).click();
      assert(await row(l.childId).locator('[data-manage=password]').evaluate(el=>el===document.activeElement));
      await openManaged(a);await act(l.childId,'password');
      await keyButton('查看当前密码').click();await input.waitFor();
      assert((await input.inputValue())===generated);
      const b=await signIn(origin,l.account,generated);
      if(i===2){
        await keyButton('隐藏密码').click();
        const personal='Self!7a'+randomUUID();
        await b('change-password',{currentPassword:generated,newPassword:personal});
        await keyButton('查看当前密码').click();await card.getByText('用户已设置',{exact:true}).waitFor();
        assert(await keyButton('查看当前密码').isHidden());
        assert(await input.isHidden());assert.equal(await input.inputValue(),'');
        await signIn(origin,l.account,personal);
      }
    }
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
