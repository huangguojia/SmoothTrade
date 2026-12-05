const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {runLocalSite,grantCustomerCategories,signIn}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,dollar}=require('./workspace-helpers.cjs');

async function acceptManagedJournal(origin,password,logins={}){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  async function open(account){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:880}});
    page.setDefaultTimeout(10000);
    assert((await page.request.post(origin+'/api/login',{data:{username:account,password:logins[account]||password}})).ok());
    await page.goto(origin);return page;
  }
  try{
    const [a,...buyers]=await Promise.all(['distributor','channel.child','channel.child.b'].map(open));
    await go(a,'管理下级');
    const detail=a.locator('[data-managed-detail]'),journal=detail.locator('[data-managed-journal]');
    const result=journal.locator('[data-journal-results]'),type=journal.getByLabel('流水类型');
    const start=journal.getByLabel('开始日期'),end=journal.getByLabel('结束日期');
    const displayDay=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date(value));
    const refundLabels=['退款退回余额','逐单退款'];
    for(const [i,b] of buyers.entries()){
      const [response]=await Promise.all([b.waitForResponse(r=>r.url().endsWith('/api/channels') && r.ok()),go(b,'我的充值')]);
      const d=await response.json(),wallet=d.childWallets[0];
      assert.equal(d.childWallets.length,1);
      assert.equal(await b.locator('.child-wallet-totals dd').first().innerText(),dollar(wallet.available/100));
      const rowButton=a.locator('[data-manage=history][data-child="'+wallet.childId+'"]');
      await rowButton.click();
      await detail.getByText('流水对象',{exact:true}).waitFor();
      assert.equal(await detail.locator('.managed-identity h3').innerText(),wallet.name);
      assert.equal(await detail.locator('.managed-identity bdi').innerText(),i?'channel.child.b':'channel.child');
      assert.equal(await type.inputValue(),'');assert.equal(await start.inputValue(),'');assert.equal(await end.inputValue(),'');
      const expected=new Map(),payments=new Map(wallet.entries.map(e=>[e.id,e.reference]));
      // The B account supplies its own balance and per-order journals independently of the A page.
      for(const e of wallet.entries)expected.set(e.reference,[displayDay(e.at),
        {child_topup:'充值到账',receipt:'余额支付',repay:'退款退回余额'}[e.kind],dollar(e.amount/100),dollar(e.balance/100),
        e.orderNo||'—',e.reference,e.kind==='repay'?payments.get(e.sourceId):'—']);
      for(const e of d.walletEntries.filter(e=>e.retailMethod!=='balance')){
        expected.set(e.reference,[displayDay(e.at),e.kind==='repay'?'逐单退款':'逐单收款',dollar(e.amount/100),'—',
          e.orderNo,e.reference,e.originalPaymentReference||'—']);
      }
      async function verify(predicate=()=>true){
        const wanted=[...expected.values()].filter(predicate).sort((x,y)=>x[5].localeCompare(y[5]));
        const cells=await result.locator('tbody tr').evaluateAll(rows=>rows.map(r=>[...r.querySelectorAll('.portal-cell-value')].map(c=>c.textContent)));
        assert.deepEqual(cells.sort((x,y)=>x[5].localeCompare(y[5])),wanted);
        assert.equal(await journal.locator('[role=status] b').innerText(),String(wanted.length));
        if(!wanted.length)await result.getByText('资金流水 0 笔',{exact:true}).waitFor();
      }
      await verify();
      assert.equal(await result.locator('tbody tr').filter({hasText:'充值到账'}).getByRole('button').count(),0);
      for(const [key,labels] of [['topup',['充值到账']],['balance',['余额支付']],['direct',['逐单收款']],['refund',refundLabels]]){
        await type.selectOption(key);await verify(row=>labels.includes(row[1]));
      }
      const day=[...expected.values()].find(r=>refundLabels.includes(r[1]))[0];
      await start.fill(day);await end.fill(day);
      const matches=r=>r[0]===day && refundLabels.includes(r[1]);await verify(matches);
      const refreshed=await journal.elementHandle();
      await detail.locator('section.panel').filter({has:a.getByRole('heading',{name:'交易流水',exact:true})}).locator('[data-refresh-table]').click();
      await a.waitForFunction(el=>!el.isConnected,refreshed);
      assert.equal(await type.inputValue(),'refund');await verify(matches);
      const filteredOrder=result.getByRole('button').first();
      await filteredOrder.click();await a.getByRole('dialog').getByRole('button',{name:'关闭订单详情'}).click();
      await verify(matches);assert.equal(await start.inputValue(),day);assert.equal(await end.inputValue(),day);
      await journal.getByRole('button',{name:'清除筛选'}).click();await verify();
      for(const postingDay of new Set([...expected.values()].map(r=>r[0]))){
        await start.fill(postingDay);await end.fill(postingDay);await type.selectOption('topup');
        await verify(r=>r[0]===postingDay && r[1]==='充值到账');
      }
      await journal.getByRole('button',{name:'清除筛选'}).click();
      if(i===1)await a.setViewportSize({width:390,height:844});
      // Open every order entry, including refunds. Close returns focus to the same row.
      for(const record of expected.values()){
        if(record[4]==='—')continue;
        const row=result.getByRole('row').filter({has:a.getByRole('cell',{name:record[5],exact:true})})
          .filter({has:a.getByText(record[1],{exact:true})});
        const link=row.getByRole('button',{name:record[4],exact:true});await link.click();
        const drawer=a.getByRole('dialog',{name:record[4],exact:true});
        await drawer.getByText(wallet.name,{exact:true}).waitFor();
        await drawer.getByText(record[5],{exact:true}).first().waitFor();
        await drawer.getByRole('button',{name:'关闭订单详情'}).click();
        assert(await link.evaluate(el=>el===document.activeElement));
      }
      assert(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await end.fill('2000-01-01');await verify(()=>false);
      await start.fill('2000-01-02');await journal.getByText('请选择有效的起止日期').waitFor();
      assert.equal(await result.locator('tr').count(),0);
      console.log('PASS',wallet.name,JSON.stringify(Object.fromEntries(['充值到账','余额支付','逐单收款',...refundLabels].map(label=>{
        const own=[...expected.values()].filter(row=>row[1]===label);
        return [label,[own.length,own.reduce((sum,row)=>sum+Math.round(Number(row[2].slice(1))*100),0)/100]];
      }))));
    }
  }finally{await browser.close();}
}

module.exports={acceptManagedJournal};
if(require.main===module)runLocalSite(async(origin,password)=>{
  const {admin,ops,a,b,finance,parentId,child,post,draft}=await setup(origin,password);
  const {customer}=await admin('customers',{name:'二级乙',account:'channel.child.b',password});
  await grantCustomerCategories(admin,customer,['外部货盘']);
  await post(a,'propose',{account:customer.account});const {id}=(await ops('channels')).requests.at(-1);
  await post(ops,'approve_link',{id});await post(admin,'activate',{id});
  await post(a,'price',{childId:customer.id,scope:'category',key:'外部货盘',currency:'USD',add:2});
  const second=await signIn(origin,customer.account,password);
  await post(finance,'topup',{parentId,amount:100,reference:'A-PLATFORM',voucher:'A-TEST'});
  for(const l of [child,customer])await post(a,'child_topup',{childId:l.id,amount:50});
  for(const [buyer,method,ref] of [[b,'balance','J1'],[b,'direct','J2'],[second,'direct','J3']]){
    const {orderNos:[no]}=await buyer('orders/actions/create',{order:{...draft,items:[{sku:'CH-B',qty:1}],referenceNo:ref},retailMethod:method,requestId:randomUUID()});
    if(method==='direct'){
      const sale=(await a('channels')).walletSales.find(s=>s.orderNo===no);
      await post(a,'parent_receipt',{orderNo:no,holdId:sale.holdId,amount:15,reference:'PAY-'+ref,voucher:ref});
    }
    await ops('orders/'+no+'/actions/review_order',{approved:false,note:'测试原路退款'});
    if(method==='direct'){
      const refund=(await a('channels')).refunds.find(r=>r.orderNo===no);
      await post(a,'parent_refund',{id:refund.id,amount:15,reference:'REFUND-'+ref,voucher:ref});
    }
  }
  await acceptManagedJournal(origin,password);
}).catch(e=>{console.error(e);process.exitCode=1;});
