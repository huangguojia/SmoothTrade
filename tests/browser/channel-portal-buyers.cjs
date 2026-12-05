const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {runLocalSite,signIn,grantCustomerCategories}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,readRow,dollar}=require('./workspace-helpers.cjs');
const {verifyPendingHold}=require('./channel-portal-wallet.cjs');
const {acceptApproval}=require('./channel-portal-approval.cjs');
const {acceptCancellation}=require('./channel-portal-refund.cjs');
const {acceptBalanceCancellation}=require('./channel-balance-cancellation.cjs');
const {acceptBalanceReorder}=require('./channel-balance-reorder.cjs');
const {acceptRemainingReturns}=require('./channel-remaining-returns.cjs');

const buyers=[
  {account:'channel.child.b',name:'二级乙',sku:'CH-B',category:'外部货盘',vendor:'sup.channel.1',method:'direct',
    orders:[{qty:2,decision:'approve',paid:27,refund:0},{qty:1,decision:'pending',paid:15,refund:0}]},
  {account:'channel.child.c',name:'二级丙',sku:'CH-A',category:'国内货盘',vendor:'sup.channel.0',method:'balance',
    orders:[{qty:3,decision:'approve',paid:39,refund:0},{qty:1,decision:'reject',paid:15,refund:15}]},
];

// Submit the sample through the normal role APIs. Stable order and transfer references also exercise replay.
async function placeSample(origin,password,logins,date){
  const [admin,a,ops,finance]=await Promise.all(['admin','distributor','operations','finance'].map(n=>signIn(origin,n,password)));
  const [{state},channels,{accounts}]=await Promise.all([admin('state'),a('channels'),admin('suppliers')]);
  const prefix='PORTAL-MULTI-'+date;
  const post=(user,action,key,fields)=>user('channels',{action,requestId:prefix+'-'+key,...fields});
  const funds=(key,amount)=>({amount,reference:prefix+'-'+key,voucher:'TEST-'+key});
  const parentId=channels.wallets[0].parentId;
  const byAccount={};
  for(const buyer of buyers){
    const {account,name,category,vendor,method,sku}=buyer;
    const link=channels.links.find(l=>l.account===account && l.child===name && l.parentId===parentId);
    assert(link,'Expected active account '+account);
    const customer=state.customers.find(c=>c.id===link.childId);
    const supplierId=accounts.find(s=>s.username===vendor).id;
    const scopes=[{category,supplierIds:[supplierId]}];
    if(!customer.visibleCategories.length)await grantCustomerCategories(admin,customer,[category],scopes);
    else {assert.deepEqual(customer.visibleCategories,[category]);assert.deepEqual(customer.supplierScope,scopes);}
    const short=account.at(-1).toUpperCase();
    await post(a,'price',short+'-PRICE',{childId:customer.id,scope:'category',key:category,currency:'USD',add:2});
    const b=await signIn(origin,account,logins[account]);
    if(method==='direct')await post(finance,'topup','PLATFORM',{parentId,...funds('PLATFORM',82)});
    else await post(a,'child_topup','C-TOPUP',{childId:customer.id,...funds('C-TOPUP',60)});
    const orders=[];
    for(const [i,sample] of buyer.orders.entries()){
      const key=short+'-'+(i+1),ref=prefix+'-'+key;
      const command={requestId:ref,retailMethod:method,order:{referenceNo:ref,date,recipientName:name+'验收',address1:'1 Test Road',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items:[{sku,qty:sample.qty}]}};
      const {orderNos:[no]}=await b('orders/actions/create',command);
      assert.deepEqual((await b('orders/actions/create',command)).orderNos,[no]);
      const sale=(await a('channels')).walletSales.find(s=>s.orderNo===no);
      assert.equal(sale.due,sample.paid*100);
      if(method==='direct')await post(a,'parent_receipt',key+'-PAY',{orderNo:no,holdId:sale.holdId,...funds(key+'-PAY',sample.paid)});
      if(sale.stage==='held' && sample.decision!=='pending'){
        const decision=sample.decision==='approve'?{approved:true,operation:3,logistics:0,assignments:[{sku,supplierId,origin:'国内发货'}]}:{approved:false,note:'验收样单，收件资料待补'};
        await ops('orders/'+no+'/actions/review_order',decision);
      }
      orders.push({...sample,no});
    }
    byAccount[account]=orders;
  }
  return byAccount;
}

async function verifyBuyers(origin,password,logins,orders,original){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const open=async(account,menu)=>{
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:960}});
    assert((await page.request.post(origin+'/api/login',{data:{username:account,password:logins[account]||password}})).ok());
    await page.goto(origin);await go(page,menu);return page;
  };
  const saleTable=p=>p.locator('section.panel').filter({has:p.getByRole('heading',{name:'二级收退款与订单对账',exact:true})});
  try{
    const a=await open('distributor','My Portal'),finance=await open('finance','渠道收益结算');
    const portal=a.locator('#channel-panel'),summary=portal.locator('[data-portal-overview]'),detail=portal.locator('[data-portal-detail]');
    const parentApi=await signIn(origin,'distributor',password),data=await parentApi('channels');
    const recorded=data.walletEntries.filter(e=>['receipt','repay'].includes(e.kind));
    assert.equal(new Set(Object.values(orders).flat().map(s=>s.no)).size,4);
    for(const {account,name} of buyers){
      const buyerPage=await open(account,'订单售后'), own=orders[account];
      const totals=own.reduce(([p,r],s)=>[p+s.paid,r+s.refund],[0,0]);
      await portal.locator('[name=child]').fill(account);
      await portal.locator('.metric-grid [data-portal-view=overview]').click();
      const row=await readRow(summary.locator('table'),account);
      assert.deepEqual([row['订单数'],row['支付总额'],row['退款总额'],row['净消费'],row['当前充值余额']],
        ['2',dollar(totals[0]),dollar(totals[1]),dollar(totals[0]-totals[1]),dollar(account.endsWith('.c')?21:0)]);
      await summary.locator('[data-portal-view=orders]').click();
      assert.deepEqual((await detail.locator('[data-portal-original]').allTextContents()).sort(),own.map(s=>s.no).sort());
      for(const s of own){
        const displayed=await readRow(detail.locator('table'),s.no);
        assert.equal(displayed['二级分销商'],name);
        assert.deepEqual([displayed['原单实付'],displayed['原单已退'],displayed['原单净消费']],[s.paid,s.refund,s.paid-s.refund].map(dollar));
        for(const p of [buyerPage,finance]){
          const sale=await readRow(saleTable(p),s.no);
          assert.deepEqual([sale['一级已收'],sale['已退二级']],[dollar(s.paid),dollar(s.refund)]);
        }
        const flows=recorded.filter(e=>e.orderNo===s.no);
        assert.deepEqual(flows.map(e=>[e.kind,e.amount]),s.refund?[['receipt',s.paid*100],['repay',s.refund*100]]:[['receipt',s.paid*100]]);
        if(s.refund)assert.equal(flows[1].sourceId,flows[0].id);
      }
      const foreign=Object.values(orders).flat().filter(s=>!own.includes(s));
      for(const other of foreign)assert.equal(await saleTable(buyerPage).getByRole('cell',{name:other.no,exact:true}).count(),0);
      assert.equal(await saleTable(buyerPage).locator('tbody tr').count(),2);
      await detail.locator('.portal-switch [data-portal-view=ledger]').click();
      assert.deepEqual((await detail.locator('[data-portal-original]').allTextContents()).sort(),own.flatMap(s=>s.refund?[s.no,s.no]:[s.no]).sort());
      await buyerPage.close();
    }
    await portal.locator('[name=child]').fill('');
    const samples=Object.values(orders).flat(),paid=original.paid+96,refunded=original.refunded+15;
    assert.deepEqual(await portal.locator('.metric strong').allTextContents(),[dollar(original.available+13),'3',String(original.count+samples.length),dollar(paid-refunded)]);
    assert.equal(data.wallets[0].frozen,1300);
    await portal.locator('.metric-grid [data-portal-view=overview]').click();
    assert.equal(await summary.locator('tbody tr').count(),3);
    const financeApi=await signIn(origin,'finance',password);
    await verifyPendingHold(a,await financeApi('channels'),orders['channel.child.b'].find(s=>s.decision==='pending').no,original.available);
    console.log('PASS multi-B portal, buyer isolation and finance: paid',paid,'refunded',refunded,'net',paid-refunded,JSON.stringify(Object.fromEntries(Object.entries(orders).map(([k,ss])=>[k,ss.map(s=>s.no)]))));
  }finally{await browser.close();}
}

module.exports={placeSample,verifyBuyers};
if(require.main===module)runLocalSite(async(origin,password)=>{
  const {admin,a,ops,post}=await setup(origin,password);
  const logins={};
  for(const {account,name} of buyers){
    await admin('customers',{account,name,password});await post(a,'propose',{account});
    const {id}=(await ops('channels')).requests.find(r=>r.account===account);
    await post(ops,'approve_link',{id});await post(admin,'activate',{id});logins[account]=password;
  }
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
  const orders=await placeSample(origin,password,logins,date);
  assert.deepEqual(await placeSample(origin,password,logins,date),orders);
  await verifyBuyers(origin,password,logins,orders,{count:0,paid:0,refunded:0,available:0});
  const pending=orders['channel.child.b'].find(s=>s.decision==='pending').no;
  await acceptApproval(origin,password,pending,13);
  await acceptCancellation(origin,password,logins['channel.child.b'],pending,13);
  const balanceOrder=orders['channel.child.c'].find(s=>s.decision==='approve').no;
  await acceptBalanceCancellation(origin,password,logins['channel.child.c'],balanceOrder,26);
  const reordered=await acceptBalanceReorder(origin,password,logins['channel.child.c'],balanceOrder,59);
  await acceptRemainingReturns(origin,password,logins['channel.child.c'],reordered,36);
}).catch(e=>{console.error(e);process.exitCode=1;});
