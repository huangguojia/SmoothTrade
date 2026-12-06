const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFile}=require('node:fs/promises');
const {runLocalSite,signIn}=require('../helpers/local-site.cjs');
const {channelSite,setChannelCutover}=require('../helpers/channel-site.cjs');
const {go,write,readRow,check,dollar}=require('./workspace-helpers.cjs');
const {acceptSupplierSettlements}=require('./supplier-settlement-round.cjs');
const {acceptMergedSettlement}=require('./supplier-merged-settlement.cjs');
const {openHistoricalEarnings}=require('./parent-earnings-helpers.cjs');

function panel(page,title){return page.locator('section.panel').filter({has:page.getByRole('heading',{name:title,exact:true})});}
function form(page,action){return page.locator('[data-channel-action="'+action+'"]');}
async function channelSubmit(page,f,values={}){
  for(const [key,val] of Object.entries(values))await f.locator('[name="'+key+'"]').fill(val);
  const original=await f.elementHandle();
  await write(page,f.getByRole('button'),'/channels');
  await page.waitForFunction(el=>!el.isConnected || el.closest('#action-drawer:not(.show)'),original);
}
async function earnings(page,role,no,stage,expected,payable=expected[6]){
  await go(page,role==='一级'?'渠道收益':'渠道收益结算');
  if(role==='一级')await openHistoricalEarnings(page);
  const row=await readRow(panel(page,'下级订单与差价'),no);
  const cols=['商品金额','原差价','退款冲回','净收益','已付分摊','可结算'];
  const actual=cols.map(k=>row[k].replace('$-','-$').replace('-$0.00','$0.00'));
  check(stage+' '+role,[row['履约进度'],...actual,row['状态']],[expected[0],...expected.slice(1,7).map(dollar),expected[7]]);
  assert.equal(await form(page,'payout').count(),role==='财务' && payable>0?1:0);
  if(role==='一级') assert.doesNotMatch(await page.locator('#channel-panel').innerText(),/PRIVATE-UAT|UAT-B-PAY/);
}
async function parentBalance(page,role,expected){
  const totals=await readRow(panel(page,role==='一级'?'渠道收益':'渠道收益结算'),/./);
  check(role+' 合并可付',totals['可结算净额 (USD)'].replace('$-','-$'),dollar(expected));
}
async function supplierRow(page,no,sku,qty,amount){
  await go(page,'订单管理');
  const row=await readRow(page.locator('.supplier-orders-table'),no);
  assert(row['SKU / 数量'].includes(sku+' × '+qty));
  assert(!row['SKU / 数量'].includes(sku==='CH-A'?'CH-B':'CH-A'));
  assert(row['账单金额'].includes(dollar(amount)));
  return row;
}
async function ship(page,no,sku,qty,amount,tracking){
  const row=await supplierRow(page,no,sku,qty,amount);
  check('供应商 '+sku,[row['发货状态'],row['账单金额'].split(/\s/)[0]],['待上传物流',dollar(amount)]);
  await page.locator('.supplier-orders-table tr').filter({hasText:no}).locator('[data-supplier-task]').click();
  await page.locator('#unified-carrier').selectOption({label:'UPS'});
  await page.locator('#unified-tracking').fill(tracking);
  await write(page,page.locator('[data-unified-submit="ship"]'),'/action');
  const after=await supplierRow(page,no,sku,qty,amount);
  assert(after['物流'].includes(tracking));assert.match(after['发货状态'],/已发货/);
}
async function purchase(b,reference,bank,items,amount){
  await go(b,'创建与导入订单');assert.equal(await b.locator('#role-nav').getByText('渠道收益').count(),0);
  await b.locator('[data-single-order]').first().click();
  for(const [key,val] of Object.entries({reference,recipient:'PRIVATE-UAT',address1:'1 UAT Avenue',city:'Test City',state:'CA',postal:'90001'})) await b.locator('#single-'+key).fill(val);
  for(const [i,item] of items.entries()){
    if(i)await b.locator('[data-add-order-line]').click();
    const line=b.locator('#single-order-items [data-order-line]').nth(i);
    await line.locator('.single-category').selectOption(item.category);
    await line.locator('.single-sku').fill(item.sku);await line.locator('[data-pick-single-sku="'+item.sku+'"]').click();
    await line.locator('.single-qty').fill(String(item.qty));
  }
  await b.locator('#single-order-type').selectOption('direct');await b.locator('#single-paid').fill(String(amount));
  await b.locator('#single-pay-method').selectOption({label:'Bank Transfer'});
  await b.locator('#single-pay-reference').fill(bank);
  await b.locator('#single-proof').setInputFiles({name:'UAT-receipt.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nmock transfer\n%%EOF')});
  console.log('二级下单摘要',await b.locator('#single-order-summary').innerText());
  assert((await b.locator('#single-order-summary').innerText()).includes(dollar(amount)));
  const {orderNos}=await write(b,b.locator('[data-submit-single-order]'),'/orders/actions/create');
  assert.equal(orderNos.length,1);
  return orderNos[0];
}
async function reviewOrder(ops,no,vendors,amount,bank){
  await go(ops,'订单管理');await ops.locator('[data-review-order-open="'+no+'"]').click();
  check('运营核对随单付款',[await ops.locator('#combined-paid').inputValue().then(Number),await ops.locator('#combined-reference').inputValue()],[amount,bank]);
  for(const v of vendors)assert.equal(await ops.locator('[data-routing-sku="'+v.sku+'"]').inputValue(),v.id);
  const routing=ops.locator('#review-supplier-routing');
  assert.equal(await routing.locator('select:not([data-routing-origin])').count(),0);
  assert.equal(await routing.locator('[data-routing-group]').count(),new Set(vendors.map(v=>v.id)).size);
  check('运营费用',[Number(await ops.locator('#review-operation-fee').inputValue()),Number(await ops.locator('#review-logistics-fee').inputValue())],[3,0]);
  await ops.locator('#combined-decision').selectOption('confirm');
  await write(ops,ops.locator('[data-review-order][data-decision=approve]'),'/review_order');
}
async function refund({b,ops,finance,a},no,kind,amount,ref,sku){
  await go(b,'我的订单');await b.locator('[data-channel-order="'+no+'"]').click();
  const f=form(b,'refund').filter({has:b.locator('[name=kind][value='+kind+']')});
  if(kind==='goods')await f.locator('[name=sku]').selectOption(sku);
  await channelSubmit(b,f,kind==='goods'?{qty:'1',reason:'退回一件 '+sku}:{amount:'1',reason:'退操作费一美元'});
  await go(ops,'订单管理');await ops.locator('[data-channel-review]').click();
  const review=form(ops,'approve_refund');
  const reviewRow=review.locator('xpath=ancestor::tr');assert.match(await reviewRow.innerText(),/待运营审核/);assert((await reviewRow.innerText()).includes(dollar(amount)));
  await channelSubmit(ops,review);
  await go(finance,'渠道收益结算');const pay=form(finance,'post_refund');
  const payRow=pay.locator('xpath=ancestor::tr');assert.match(await payRow.innerText(),/待财务退款/);assert((await payRow.innerText()).includes(dollar(amount)));
  const held=kind==='goods'?[6,0,6,6,0]:[6,-2,4,6,-2];
  for(const [p,role] of [[a,'一级'],[finance,'财务']])
    await earnings(p,role,no,'退款待登记',['已签收',36,...held,'退款处理中']);
  await channelSubmit(finance,pay,{reference:ref,voucher:'V-'+ref});
  await go(b,'分销商往来账');
  const receipt=await readRow(panel(b,'资金流水'),ref);
  check('二级退款流水 '+ref,[receipt['类型'],receipt['金额'],receipt['记账订单 / 抵扣目标单'],receipt['状态']],
    [kind==='goods'?'售后商品退款':'售后费用退款',dollar(amount),no,'已退款']);
}
async function acceptOffset({a,b,finance,ops,s1,s2,first,external,category}){
  const bank='UAT-OFFSET-4', voucher='V-OFFSET-4';
  const second=await purchase(b,'UAT-39-2','UAT-B-PAY-2',[{sku:external.sku,category,qty:3}],39);
  assert.notEqual(first,second);
  console.log('第二轮新旧订单',first,second);
  await reviewOrder(ops,second,[external],39,'UAT-B-PAY-2');
  await go(b,'我的订单');
  const buyer=await readRow(b.locator('#dist-order-results'),second);
  check('新单付款',[buyer['分销商订单号'],buyer['付款状态']],['UAT-39-2','已付款']);
  await go(s1,'订单管理');
  await readRow(s1.locator('.supplier-orders-table'),first);
  assert.equal(await s1.locator('.supplier-orders-table tbody tr').filter({hasText:second}).count(),0);
  await ship(s2,second,external.sku,3,21,'UAT-EXT-2');
  for(const [p,role] of [[a,'一级'],[finance,'财务']]){
    await earnings(p,role,second,'签收前新单',['已发货',36,6,0,6,0,0,'待满足结算条件']);
    await earnings(p,role,first,'签收前旧单',['已签收',36,6,-2,4,6,-2,'待抵扣']);
    await parentBalance(p,role,-2);
  }
  await go(ops,'订单管理');await write(ops,ops.locator('[data-confirm-delivery="'+second+'"]'),'/delivery');
  for(const [p,role] of [[a,'一级'],[finance,'财务']]){
    await earnings(p,role,second,'签收后新单',['已签收',36,6,0,6,0,6,'待结算']);
    await earnings(p,role,first,'签收后旧单',['已签收',36,6,-2,4,6,-2,'待抵扣'],4);
    await parentBalance(p,role,4);
  }
  const stale=await finance.context().newPage();
  await stale.goto(finance.url());await go(stale,'渠道收益结算');
  const staleForm=form(stale,'payout');
  await staleForm.locator('[name=reference]').fill(bank);await staleForm.locator('[name=voucher]').fill(voucher);
  const payout=form(finance,'payout');
  check('财务付款表单净额（美分）',Number(await payout.locator('[name=expected]').inputValue()),400);
  await payout.locator('[name=reference]').fill(bank);await payout.locator('[name=voucher]').fill(voucher);

  // The server posts the payment, then the browser loses the acknowledgement.
  const path='**/api/channels';
  let firstRequest;
  await finance.route(path,async route=>{
    const request=route.request();
    if(request.method()!=='POST')return route.continue();
    firstRequest=request.postDataJSON();
    const upstream=await route.fetch();assert.equal(upstream.status(),200);
    await route.fulfill({status:503,json:{error:'模拟付款登记回执丢失'}});
  });
  await payout.getByRole('button').click();
  await payout.getByText('模拟付款登记回执丢失').waitFor();
  await finance.unroute(path);
  await earnings(a,'一级',second,'首次登记成功、财务回执丢失',['已签收',36,6,0,6,6,0,'已结清']);
  await parentBalance(a,'一级',0);
  const retried=finance.waitForRequest(req=>req.method()==='POST' && req.url().endsWith('/api/channels'));
  await channelSubmit(finance,payout);
  assert.deepEqual((await retried).postDataJSON(),firstRequest);
  const refused=stale.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/channels'));
  await staleForm.getByRole('button').click();
  const response=await refused;
  assert.notEqual(response.request().postDataJSON().requestId,firstRequest.requestId);
  check('旧付款表单重复登记',response.status(),409);
  await staleForm.getByText('可结算净额已变化，请刷新核对').waitFor();
  for(const [p,role] of [[a,'一级'],[finance,'财务']]){
    await earnings(p,role,first,'抵扣后旧单',['已签收',36,6,-2,4,4,0,'已结清']);
    await earnings(p,role,second,'抵扣后新单',['已签收',36,6,0,6,6,0,'已结清']);
    await parentBalance(p,role,0);
    const ledger=panel(p,'差价付款流水');
    const payouts=ledger.locator('tbody tr');
    check(role+' 实付银行流水数',await payouts.count(),2);
    for(const [no,count] of [[first,2],[second,1]]){
      const source=panel(p,'下级订单与差价');
      await source.getByRole('button',{name:'查看 '+no+' 的差价付款流水',exact:true}).click();
      await ledger.getByText('当前订单：'+no,{exact:true}).waitFor();
      check(role+' 按单查流水 '+no,await payouts.count(),count);
      const row=await readRow(ledger,bank);
      check(role+' 抵扣付款凭证与实付',[row['凭证编号'],row['整笔实付']],[voucher,'$4.00']);
      const batch=payouts.filter({hasText:bank});
      for(const [order,label,value] of [[first,'抵扣已付差价',-2],[second,'结算差价',6]]){
        const allocation=batch.locator('[data-channel-allocation]').filter({hasText:order});
        check(role+' '+order+' '+label,(await allocation.innerText()).replace('$-','-$').replace(/\s+/g,' ').trim(),order+' '+label+' '+dollar(value));
      }
      if(no===first)check(role+' 保留原付款',(await readRow(ledger,'UAT-A-6'))['整笔实付'],'$6.00');
    }
    await ledger.getByRole('button',{name:'查看 '+first+' 的差价付款流水',exact:true}).click();
    await ledger.getByText('当前订单：'+first,{exact:true}).waitFor();
    await ledger.getByRole('button',{name:'查看全部流水',exact:true}).click();
    check(role+' 全部实付合计',await payouts.locator('td:last-child').allInnerTexts().then(v=>v.reduce((n,x)=>n+Number(x.slice(1)),0)),10);
    assert.equal(await form(p,'payout').count(),0);
  }
  await go(b,'分销商往来账');
  const funds=panel(b,'资金流水');
  const received=await readRow(funds,'UAT-B-PAY-2');
  check('二级新单原付款',[received['类型'],received['金额'],received['记账订单 / 抵扣目标单']],['原收款','$39.00',second]);
  check('二级旧单退款仍归原单',[(await readRow(funds,'UAT-RETURN-12'))['记账订单 / 抵扣目标单'],(await readRow(funds,'UAT-FEE-1'))['记账订单 / 抵扣目标单']],[first,first]);
  assert.equal(await funds.locator('tbody tr').filter({hasText:bank}).count(),0);
  return {second,stale,paidRequest:firstRequest};
}
// Compare the bank payment and every signed allocation, including the original voucher.
async function bankPayment(ledger,reference){
  const row=await readRow(ledger,reference);
  const allocations=await ledger.locator('tbody tr').filter({hasText:reference})
    .locator('[data-channel-allocation]').allInnerTexts();
  return [row['凭证编号'],row['整笔实付'],allocations.map(text=>text.trim().replace(/\s+/g,' ').replace('$-','-$'))];
}
async function acceptThirdOrder(accounts,first,{second,stale,paidRequest},external,category){
  const {a,b,finance,ops,s2}=accounts;
  const roles=[[a,'一级'],[finance,'财务']];
  const oldBank='UAT-OFFSET-4',newBank='UAT-THIRD-4';
  async function postedPayments(){
    return finance.evaluate(async ()=>{
      const response=await fetch('/api/channels',{cache:'no-store'});
      if(!response.ok)throw Error('读取财务流水失败 '+response.status);
      return (await response.json()).payouts;
    });
  }
  const originalPayments=await postedPayments();
  const oldPayment=['V-OFFSET-4','$4.00',[first+' 抵扣已付差价 -$2.00',second+' 结算差价 $6.00']];
  const firstClosed=['已签收',36,6,-2,4,4,0,'已结清'];
  const secondOwes=['已签收',36,6,-2,4,6,-2,'待抵扣'];
  for(const [p,role] of roles) {
    await earnings(p,role,second,'第二单退款前',['已签收',36,6,0,6,6,0,'已结清']);
    check(role+' 退款前原分摊',await bankPayment(panel(p,'差价付款流水'),oldBank),oldPayment);
  }
  await refund(accounts,second,'goods',12,'UAT-R2-12',external.sku);
  for(const [p,role] of roles){
    await earnings(p,role,first,'第二单退款后第一单',firstClosed);
    await earnings(p,role,second,'第二单退款后',secondOwes);
    await parentBalance(p,role,-2);
    check(role+' 退款后原分摊',await bankPayment(panel(p,'差价付款流水'),oldBank),oldPayment);
  }
  const third=await purchase(b,'UAT-39-3','UAT-B-PAY-3',[{sku:external.sku,category,qty:3}],39);
  assert.equal(new Set([first,second,third]).size,3);console.log('第三轮订单号',first,second,third);
  await reviewOrder(ops,third,[external],39,'UAT-B-PAY-3');
  await ship(s2,third,external.sku,3,21,'UAT-EXT-3');
  for(const [p,role] of roles){
    await earnings(p,role,third,'第三单发货后',['已发货',36,6,0,6,0,0,'待满足结算条件']);
    await parentBalance(p,role,-2);
  }
  await go(ops,'订单管理');await write(ops,ops.locator('[data-confirm-delivery="'+third+'"]'),'/delivery');
  for(const [p,role] of roles){
    await earnings(p,role,first,'第三单签收后第一单',firstClosed,4);
    await earnings(p,role,second,'第三单签收后第二单',secondOwes,4);
    await earnings(p,role,third,'第三单签收后',['已签收',36,6,0,6,0,6,'待结算'],4);
    await parentBalance(p,role,4);
  }
  const replayStatus=await finance.evaluate(async body=>{
    const response=await fetch('/api/channels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return response.status;
  },paidRequest);
  check('第三单可付时重放上次成功请求',replayStatus,200);
  assert.deepEqual(await postedPayments(),originalPayments);
  // The previous round also showed $4. Use an unused bank reference on that older open form.
  const oldForm=form(stale,'payout');
  await oldForm.locator('[name=reference]').fill('UAT-STALE-COMPOSITION');
  await oldForm.locator('[name=voucher]').fill('V-STALE');
  const oldResponse=stale.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/channels'));
  await oldForm.getByRole('button').click();
  check('相同净额、不同订单的旧表单',(await oldResponse).status(),409);
  await oldForm.getByText('结算订单或分摊已变化，请刷新核对').waitFor();
  await stale.close();
  assert.deepEqual(await postedPayments(),originalPayments);
  await parentBalance(finance,'财务',4);
  await channelSubmit(finance,form(finance,'payout'),{reference:newBank,voucher:'V-THIRD-4'});
  const allPayments=await postedPayments();
  assert.equal(allPayments.length,3);
  assert.deepEqual(allPayments.slice(0,2),originalPayments);
  const transfers=['UAT-A-6',oldBank,newBank];
  const newPayment=['V-THIRD-4','$4.00',[second+' 抵扣已付差价 -$2.00',third+' 结算差价 $6.00']];
  for(const [p,role] of roles){
    await earnings(p,role,first,'最终第一单',firstClosed);
    await earnings(p,role,second,'最终第二单',['已签收',36,6,-2,4,4,0,'已结清']);
    await earnings(p,role,third,'最终第三单',['已签收',36,6,0,6,6,0,'已结清']);
    await parentBalance(p,role,0);
    const ledger=panel(p,'差价付款流水');
    check(role+' 原实付与分摊',await bankPayment(ledger,oldBank),oldPayment);
    check(role+' 新实付与分摊',await bankPayment(ledger,newBank),newPayment);
    check(role+' 首笔实付与分摊',await bankPayment(ledger,transfers[0]),['V-PAY-6','$6.00',[first+' 结算差价 $6.00']]);
    const rows=ledger.locator('tbody tr');
    check(role+' 全部实付',[await rows.count(),(await rows.locator('td:last-child').allInnerTexts()).reduce((n,x)=>n+Number(x.slice(1)),0)],[3,14]);
    for(const [no,expected] of [[first,[transfers[0],oldBank]],[second,[oldBank,newBank]],[third,[newBank]]]){
      await panel(p,'下级订单与差价').getByRole('button',{name:'查看 '+no+' 的差价付款流水',exact:true}).click();
      check(role+' 按单回查 '+no,await rows.count(),expected.length);
      for(const reference of expected) await readRow(ledger,reference);
    }
  }
  await go(b,'分销商往来账');
  const statement=panel(b,'资金流水');
  const refunds=statement.locator('tbody tr').filter({hasText:'售后商品退款'}).filter({hasText:second});
  const receipt=await readRow(statement,'UAT-R2-12');
  check('二级第二单退款笔数、金额和关联单',[await refunds.count(),receipt['金额'],receipt['记账订单 / 抵扣目标单']],[1,'$12.00',second]);
  for(const [ref,no] of [['UAT-B-PAY-2',second],['UAT-B-PAY-3',third]]){
    const row=await readRow(statement,ref);
    check('二级原付款 '+no,[row['金额'],row['记账订单 / 抵扣目标单']],['$39.00',no]);
  }
  return third;
}
async function accept(origin,password,receiptScenario){
  const [adminApi,opsApi]=await Promise.all(['admin','operations'].map(u=>signIn(origin,u,password)));
  const {categories,child,vendors,parentId}=await channelSite(origin,password,adminApi,opsApi,true);
  for(const category of categories)await adminApi('category-fees',{category,settings:{operation:3,logistics:0},expected:null,reason:'验收合同'});
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  await vendors[0].api('state/changes',{changes:[{field:'purchases',key:'UAT-IN',before:[],after:[{poNo:'UAT-IN',date,sku:'CH-A',qty:2,price:8,currency:'USD',status:'已入库'}]}],auditLogs:[]});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const errors=[];
  try{
    async function login(username){
      const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
      const p=await context.newPage();
      p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());
      await p.goto(origin);await p.locator('#login-username').fill(username);await p.locator('#login-password').fill(password);
      await p.locator('.login-button').click();await p.locator('#role-nav button').first().waitFor();
      assert.equal((await p.locator('#signed-username').innerText()).trim(),username);return p;
    }
    const [admin,ops,finance,a,b,s1,s2]=await Promise.all(['admin','operations','finance','distributor',child.account,...vendors.map(v=>v.username)].map(login));
    for(const [role,page] of [['一级',a],['二级',b]]){
      const allowed=await page.evaluate(async()=>{
        const response=await fetch('/api/state'),data=await response.json();
        if(!response.ok)throw Error(data.error || '读取分销商权限失败');
        return data.state.customers[0].visibleCategories;
      });
      check(role+' 已明确授权的采购品类',allowed,categories);
    }
    assert.equal(await a.locator('#role-nav').getByText('My Portal',{exact:true}).count(),0);
    await go(ops,'分销商管理');
    const enable=form(ops,'enable_portal');
    await enable.locator('select').selectOption(parentId);
    await channelSubmit(ops,enable);
    await go(a,'My Portal');
    await a.getByRole('heading',{name:'下级经营明细',exact:true}).waitFor();
    await a.locator('[data-channel-portal-page="14"]').click();
    await a.locator('.managed-binding summary').click();
    await channelSubmit(a,form(a,'propose'),{account:child.account});
    await go(ops,'分销商管理');let row=await readRow(panel(ops,'二级分销关系'),child.account);
    check('运营接到申请',row['状态'],'待运营审核');await channelSubmit(ops,form(ops,'approve_link'));
    await go(admin,'账号与角色');row=await readRow(panel(admin,'二级分销关系'),child.account);
    check('管理员启用前',row['状态'],'待启用');await channelSubmit(admin,form(admin,'activate'));
    check('管理员启用后',(await readRow(panel(admin,'二级分销关系'),child.account))['状态'],'已启用');
    await go(a,'下级价格总览');
    for(const v of vendors){
      await a.getByRole('row').filter({has:a.getByRole('cell',{name:v.sku,exact:true})}).locator('[data-adjust-child="'+child.id+'"]').click();
      await channelSubmit(a,a.locator('[data-managed-price-editor] form').first(),{unitPrice:'12'});
      await a.getByRole('button',{name:'返回价格总览'}).click();
      row=await readRow(panel(a,'下级价格总览'),v.sku);
      check('一级为 '+v.sku+' 定价',[row['一级采购价'],row['二级采购价']],['$10.00','$12.00']);
    }
    const firstItems=vendors.map((v,i)=>({sku:v.sku,category:categories[i],qty:i===0?2:1}));
    const no=await purchase(b,'UAT-39','UAT-B-PAY',firstItems,39);
    console.log('验收系统订单号',no);
    await go(b,'我的订单');let orderRow=b.locator('#dist-order-results tbody tr').filter({hasText:no});
    row=await readRow(b.locator('#dist-order-results'),no);
    check('二级提交订单',[row['系统订单号'],row['分销商订单号'],row['审核状态'],row['付款状态']],[no,'UAT-39','待运营审核','审核中']);
    await go(a,'我的订单');assert.equal(await a.locator('#dist-order-results tbody tr').filter({hasText:no}).count(),0);
    await reviewOrder(ops,no,vendors,39,'UAT-B-PAY');
    for (const [role,page] of [['二级分销商',b],['运营',ops],['财务',finance]]) {
      const paid=await page.evaluate(async number=>{
        const {state}=await (await fetch('/api/state')).json();
        return state.orders.find(o=>o.orderNo===number).paidAmount;
      },no);
      check(role+' 核实实付 '+no,paid,39);
    }
    await go(b,'我的订单');assert.match(await orderRow.innerText(),/已付款/);
    const pending=[36,6,0,6,0,0,'待满足结算条件'];
    await earnings(a,'一级',no,'审核后',['待发货',...pending]);
    await ship(s2,no,'CH-B',1,7,'UAT-EXT');
    await go(b,'我的订单');const buyerPartial=await readRow(b.locator('#dist-order-results'),no);
    await go(ops,'订单管理');const opRow=ops.locator('#ops-order-results tbody tr').filter({hasText:no});
    const opBadges=await opRow.locator('.order-state-stack .status').allInnerTexts();
    check('首包后 二级履约 / 二级物流 / 运营履约 / 运营物流',
      [buyerPartial['履约状态'],buyerPartial['物流'].split('\n')[0],...opBadges],Array(4).fill('部分发货'));
    assert.equal(await opRow.locator('[data-confirm-delivery]').count(),0);
    for(const [p,r] of [[b,orderRow],[ops,opRow]]) {
      await r.locator('[data-order-detail]').click();
      const label=p.locator('#drawer-content span').filter({hasText:/^履约$/});
      assert.equal(await label.locator('..').locator('strong').innerText(),'部分发货');
      await p.locator('#close-drawer').click();
      const [download]=await Promise.all([p.waitForEvent('download'),p.locator('[data-export-orders]').click()]);
      const csv=await readFile(await download.path(),'utf8');
      const lines=csv.split(/\r?\n/).filter(l=>l.includes(no));
      check('订单导出 部分发货 SKU 行数',lines.filter(l=>l.includes('部分发货')).length,2);
      assert.equal(lines.length,2);
      assert(lines.find(l=>l.includes('CH-B')).includes('UAT-EXT'));
      assert(!lines.find(l=>l.includes('CH-A')).includes('UAT-EXT'));
    }
    for(const [p,role] of [[a,'一级'],[finance,'财务']])await earnings(p,role,no,'首包发出',['部分发货',...pending]);
    await ship(s1,no,'CH-A',2,16,'UAT-PLAT');
    await earnings(finance,'财务',no,'两包齐发',['已发货',...pending]);
    await go(ops,'订单管理');assert.match(await opRow.innerText(),/UAT-EXT/);assert.match(await opRow.innerText(),/UAT-PLAT/);
    await write(ops,ops.locator('[data-confirm-delivery="'+no+'"]'),'/delivery');
    for(const [p,role] of [[a,'一级'],[finance,'财务']])await earnings(p,role,no,'整单签收',['已签收',36,6,0,6,0,6,'待结算']);
    await channelSubmit(finance,form(finance,'payout'),{reference:'UAT-A-6',voucher:'V-PAY-6'});
    await earnings(a,'一级',no,'实付差价',['已签收',36,6,0,6,6,0,'已结清']);
    await refund({b,ops,finance,a},no,'goods',12,'UAT-RETURN-12','CH-A');
    await earnings(a,'一级',no,'退一件后',['已签收',36,6,-2,4,6,-2,'待抵扣']);
    await refund({b,ops,finance,a},no,'fee',1,'UAT-FEE-1');
    for(const [p,role] of [[a,'一级'],[finance,'财务']]){
      await earnings(p,role,no,'两笔退款完成',['已签收',36,6,-2,4,6,-2,'待抵扣']);
      const transfer=await readRow(panel(p,'差价付款流水'),'UAT-A-6');
      check(role+' 原付款仍保留',[transfer['按订单分摊'].includes(no),transfer['整笔实付']],[true,'$6.00']);
    }
    const statement=panel(b,'资金流水');
    const original=await readRow(statement,'UAT-B-PAY');
    check('二级原付款',[original['类型'],original['金额'],original['记账订单 / 抵扣目标单']],['原收款','$39.00',no]);
    const refundEntries=await statement.locator('tbody tr').filter({hasText:/售后商品退款|售后费用退款/}).all();
    let refunded=0;
    for(const ref of ['UAT-RETURN-12','UAT-FEE-1'])refunded+=Number((await readRow(statement,ref))['金额'].slice(1));
    check('二级净付',[refundEntries.length,refunded,Number(original['金额'].slice(1))-refunded],[2,13,26]);
    for(const [p,sku,qty,amt] of [[s1,'CH-A',2,16],[s2,'CH-B',1,7]]){
      const own=await supplierRow(p,no,sku,qty,amt);check(sku+' 售后仍为原供货应付',[own['发货状态'],own['账单金额'].split(/\s/)[0]],['已签收',dollar(amt)]);
    }
    for(const [i,v] of vendors.entries()){
      const book=(await v.api('state')).state;
      const issues=book.orders.filter(l=>l.taskId && l.orderNo===no && l.sku===v.sku);
      check('供应商出库台账 '+v.sku,[issues.length,issues.reduce((n,l)=>n+l.qty,0)],i===0?[1,2]:[0,0]);
    }
    await go(finance,'利润报表');const fin=await readRow(panel(finance,'订单利润明细'),no);
    const cols=['总应收','剩余应收','采购成本','渠道净差价','已登记售后退款','预计利润'];
    check('财务最终核算',cols.map(k=>fin[k].replace('$-','-$')),['$39.00','$0.00','$23.00','$4.00','$13.00','-$1.00']);
    const [profitFile]=await Promise.all([finance.waitForEvent('download'),finance.locator('[data-export-finance="profit"]').click()]);
    const profitCsv=await readFile(await profitFile.path(),'utf8');
    const [header,...csvRows]=profitCsv.split(/\r?\n/);
    const parseFields=line=>line.slice(1,-1).split('","');
    const profitColumn=parseFields(header).indexOf('预计利润');
    const exported=csvRows.find(line=>parseFields(line)[0]===no);
    check('首单财务导出数值',parseFields(exported)[profitColumn],'-1');
    const accounts={a,b,finance,ops,s1,s2};
    await acceptSupplierSettlements(accounts,no,vendors);
    const secondRound=await acceptOffset({...accounts,first:no,external:vendors[1],category:categories[1]});
    const third=await acceptThirdOrder(accounts,no,secondRound,vendors[1],categories[1]);
    await acceptMergedSettlement(accounts,[secondRound.second,third],receiptScenario);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
const receiptScenario=['overlapping-repayments','repeat-bank-return','bank-return']
  .find(scenario=>process.argv.includes('--'+scenario))||'normal';
runLocalSite((origin,password,root)=>{setChannelCutover(root,false);return accept(origin,password,receiptScenario);})
  .then(()=>console.log('PASS seven workspaces: merged settlement '+receiptScenario))
  .catch(e=>{console.error(e);process.exitCode=1;});
