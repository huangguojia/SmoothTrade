const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {runLocalSite}=require('../helpers/local-site.cjs');
const {setup}=require('../channel-prepaid-journey.test.cjs');
const {go,write,readRow}=require('./workspace-helpers.cjs');
const {acceptChildFunds,acceptChildImport}=require('./child-wallet.cjs');
const {verifyPortalSample}=require('./channel-portal-report.cjs');
const {exercisePortal,testPortalRecovery}=require('./channel-portal-interactions.cjs');
const {cancelSecondOrder}=require('./channel-prepaid-cancellation.cjs');
const {readParentStatement,readParentWallet}=require('./parent-earnings-helpers.cjs');

async function shipAndApproveRefund({s1,s2,b,ops,submit},no){
    for(const [i,p] of [s1,s2].entries()){
      await go(p,'订单管理');
      const row=p.locator('.supplier-orders-table tr').filter({hasText:no});
      assert.match(await row.innerText(),i?/\$7\.00/:/\$16\.00/);
      await row.locator('[data-supplier-task]').click();await p.locator('#unified-carrier').selectOption({label:'UPS'});
      await p.locator('#unified-tracking').fill(no+'-TRACK-'+i);
      await write(p,p.locator('[data-unified-submit="ship"]'),'/action');
    }
    await go(ops,'订单管理');await write(ops,ops.locator('[data-confirm-delivery="'+no+'"]'),'/delivery');
    await go(b,'我的订单');await b.locator('[data-channel-order="'+no+'"]').click();
    const form=b.locator('[data-channel-action="refund"]').filter({has:b.locator('[name=kind][value=goods]')});
    await form.locator('[name=sku]').selectOption('CH-A');await form.locator('[name=qty]').fill('1');await form.locator('[name=reason]').fill('退一件');
    await write(b,form.getByRole('button'),'/channels');
    await go(ops,'订单管理');await ops.locator('[data-channel-review]').click();await submit(ops,'approve_refund');
}

async function accept(origin,password,{child,vendors},{childPassword=password,checkRejection=true,fundedScenario}={}){
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const errors=[];
  async function login(username){
    const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:1000}});
    assert((await p.request.post(origin+'/api/login',{data:{username,password:username===child.account?childPassword:password}})).ok());
    p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());
    await p.goto(origin);p.setDefaultTimeout(9000);return p;
  }
  const panel=(p,name)=>p.locator('section.panel').filter({has:p.getByRole('heading',{name,exact:true})});
  async function submit(p,action,fields={}){
    if(['parent_receipt','parent_refund'].includes(action)){
      await go(p,'渠道收益');
      await p.locator('[data-earnings-card="'+(action==='parent_receipt'?'collect':'refund')+'"]').click();
      await p.locator('[data-earnings-work-order]').click();
    }
    const f=p.locator('[data-channel-action="'+action+'"]');
    for(const [k,v] of Object.entries(fields)){
      const input=f.locator('[name="'+k+'"]');
      if(await input.isEditable())await input.fill(String(v));
      else assert.equal(Number(await input.inputValue()),v);
    }
    await write(p,f.getByRole('button'),'/channels');
  }
  try {
    const [a,b,finance,ops,s1,s2]=await Promise.all(['distributor',child.account,'finance','operations',...vendors.map(v=>v.username)].map(login));
    async function purchase(reference,short=false,retailMethod='direct'){
      await go(b,'创建与导入订单');
      await b.locator('[data-single-order]').first().click();
      for(const [k,v] of Object.entries({reference,recipient:'样单',address1:'1 Test Road',city:'City',state:'CA',postal:'90001'}))
        await b.locator('#single-'+k).fill(v);
      for(const [i,v] of vendors.entries()){
        if(i)await b.locator('[data-add-order-line]').click();
        const item=b.locator('#single-order-items [data-order-line]').nth(i);
        await item.locator('.single-category').selectOption(i?'外部货盘':'国内货盘');
        await item.locator('.single-sku').fill(v.sku);await item.locator('[data-pick-single-sku]').click();
        await item.locator('.single-qty').fill(i?'1':'2');
      }
      await b.locator('#single-retail-method').selectOption(retailMethod);
      assert.equal(await b.locator('#single-paid').isVisible(),false);
      assert.match(await b.locator('#single-order-summary').innerText(),/向一级分销商.*39\.00/);
      const response=b.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/actions/create'));
      await b.locator('[data-submit-single-order]').click();
      const r=await response,json=await r.json();
      if(short){assert.equal(r.status(),409);assert.match(json.error,/预存款不足/);assert.equal(await b.locator('#single-reference').inputValue(),reference);return;}
      assert(r.ok(),JSON.stringify(json));return json.orderNos[0];
    }
    async function checkFunds(p,menu,expected){
      let row;
      if(p===a)row=await readParentWallet(a);
      else{await go(p,menu);row=await readRow(panel(p,'一级预存款'),/./);}
      assert.deepEqual([row['可用'],row['冻结'],row['账面余额']],expected);
    }
    async function review(no,approve){
      await go(ops,'订单管理');await ops.locator('[data-review-order-open="'+no+'"]').click();
      assert(await ops.locator('#review-operation-fee').evaluate(el=>el.readOnly));
      if(!approve)await ops.locator('#order-review-note').fill('地址待核实');
      await write(ops,ops.locator('[data-review-order][data-decision="'+(approve?'approve':'reject')+'"]'),'/review_order');
    }
    const context={a,b,finance,ops,s1,s2,panel,submit,purchase,review,checkFunds,shipAndApproveRefund};
    if(fundedScenario){await fundedScenario(context);assert.deepEqual(errors,[]);return;}
    await go(a,'My Portal');
    const home=a.locator('#channel-panel');
    await home.locator('.metric-grid [data-portal-view=wallet]').click();
    await home.getByText('预存款流水 0 笔',{exact:true}).waitFor();
    await home.locator('[data-wallet-scope=held]').click();
    await home.getByText('预存款流水 0 笔',{exact:true}).waitFor();
    await purchase('钱包余额不足',true);
    await go(finance,'渠道收益结算');
    await submit(finance,'topup',{amount:33,reference:'UI-DEP-33',voucher:'DEP'});
    if(checkRejection){
      const rejected=await purchase('驳回解冻');
      await checkFunds(a,'渠道收益',['$0.00','$33.00','$33.00']);
      await review(rejected,false);
      await checkFunds(finance,'渠道收益结算',['$33.00','$0.00','$33.00']);
    }
    const no=await purchase('预存款-39');
    await go(a,'渠道收益');await submit(a,'parent_receipt',{amount:39,reference:'UI-BUY-39',voucher:'BUY'});
    await review(no,true);
    await checkFunds(finance,'渠道收益结算',['$0.00','$0.00','$0.00']);
    await shipAndApproveRefund(context,no);
    await checkFunds(a,'渠道收益',['$10.00','$0.00','$10.00']);
    let r=await readParentStatement(a,no);
    assert.deepEqual([r['平台已退'],r['待退二级'],r['已退二级'],r['一级净差价']],['$10.00','$12.00','$0.00','$4.00']);
    await submit(a,'parent_refund',{amount:12,reference:'UI-RET-12',voucher:'RET'});
    for(const [p,menu] of [[a,'渠道收益'],[finance,'渠道收益结算'],[b,'订单售后']]){
      if(p===a)r=await readParentStatement(a,no);
      else{await go(p,menu);r=await readRow(panel(p,'二级收退款与订单对账'),no);}
      assert.deepEqual([r['二级应付'],r['一级已收'],r['已退二级'],r['待退二级']],['$39.00','$39.00','$12.00','$0.00']);
      if(p===b)assert.equal(r['平台已扣'],undefined);
      else assert.deepEqual([r['平台已扣'],r['平台已退'],r['一级净差价']],['$33.00','$10.00','$4.00']);
    }
    await go(b,'采购付款');const payment=await readRow(panel(b,'付款记录'),no);
    assert.deepEqual([payment['应付金额'],payment['实付金额'],payment['付款方式']],['$39.00','$39.00','向一级付款']);
    await cancelSecondOrder(context,no,checkRejection?3:2);
    await acceptChildFunds(context);
    await verifyPortalSample(context,{orderCount:checkRejection?4:3});
    await exercisePortal(a,{count:checkRejection?4:3});
    await testPortalRecovery(a);
    await acceptChildImport(context);
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium prepaid USD 39 across A, B, operations, finance and two suppliers; freeze, reject, charge, ship and separate refunds.');
  }finally{await browser.close();}
}
module.exports={accept};
if(require.main===module)runLocalSite(async(origin,password)=>accept(origin,password,await setup(origin,password))).catch(e=>{console.error(e);process.exitCode=1;});
