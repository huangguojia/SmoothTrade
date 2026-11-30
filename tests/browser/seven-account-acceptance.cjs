const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFile}=require('node:fs/promises');
const {runLocalSite,signIn}=require('../helpers/local-site.cjs');
const {channelSite}=require('../helpers/channel-site.cjs');

async function go(page,menu){
  await page.reload();
  await page.locator('#role-nav').getByRole('button',{name:menu,exact:true}).click();
}
async function write(page,button,path){
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith(path),{timeout:10000}),
    button.click()
  ]);
  const data=await response.json();assert(response.ok(),path+' '+JSON.stringify(data));return data;
}
function panel(page,title){return page.locator('section.panel').filter({has:page.getByRole('heading',{name:title,exact:true})});}
function form(page,action){return page.locator('[data-channel-action="'+action+'"]');}
async function channelSubmit(page,f,values={}){
  for(const [key,val] of Object.entries(values))await f.locator('[name="'+key+'"]').fill(val);
  const original=await f.elementHandle();
  await write(page,f.getByRole('button'),'/channels');
  await page.waitForFunction(el=>!el.isConnected,original);
}
async function readRow(table,needle){
  const row=table.locator('tbody tr').filter({hasText:needle});
  await row.first().waitFor();
  assert.equal(await row.count(),1,'应有唯一的行 '+needle);
  const heads=await table.locator('thead th').allInnerTexts();
  const cells=await row.locator('td').allInnerTexts();
  return Object.fromEntries(heads.map((h,i)=>[h.trim(),cells[i].trim()]));
}
function check(stage,actual,expected){
  console.log(stage,JSON.stringify(actual));
  assert.deepEqual(actual,expected,stage);
}
function dollar(n){return (n<0?'-$':'$')+Math.abs(n).toFixed(2);}
async function earnings(page,role,no,stage,expected){
  await go(page,role==='一级'?'渠道收益':'渠道收益结算');
  const row=await readRow(panel(page,'下级订单与差价'),no);
  const cols=['商品金额','原差价','退款冲回','净收益','已付分摊','可结算'];
  const actual=cols.map(k=>row[k].replace('$-','-$').replace('-$0.00','$0.00'));
  check(stage+' '+role,[row['履约进度'],...actual,row['状态']],[expected[0],...expected.slice(1,7).map(dollar),expected[7]]);
  assert.equal(await form(page,'payout').count(),role==='财务' && expected[6]>0?1:0);
  if(role==='一级') assert.doesNotMatch(await page.locator('#channel-panel').innerText(),/PRIVATE-UAT|UAT-B-PAY/);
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
async function accept(origin,password){
  const [adminApi,opsApi]=await Promise.all(['admin','operations'].map(u=>signIn(origin,u,password)));
  const {categories,child,vendors}=await channelSite(origin,password,adminApi,opsApi,true);
  for(const category of categories)await adminApi('category-fees',{category,settings:{operation:3,logistics:0},expected:null,reason:'验收合同'});
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  await vendors[0].api('state/changes',{changes:[{field:'purchases',key:'UAT-IN',before:[],after:[{poNo:'UAT-IN',date,sku:'CH-A',qty:2,price:8,currency:'USD',status:'已入库'}]}],auditLogs:[]});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const errors=[];
  try{
    async function login(username){
      const p=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
      p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());
      await p.goto(origin);await p.locator('#login-username').fill(username);await p.locator('#login-password').fill(password);
      await p.locator('.login-button').click();await p.locator('#role-nav button').first().waitFor();
      assert.equal((await p.locator('#signed-username').innerText()).trim(),username);return p;
    }
    const [admin,ops,finance,a,b,s1,s2]=await Promise.all(['admin','operations','finance','distributor',child.account,...vendors.map(v=>v.username)].map(login));
    await go(a,'我的下级');await channelSubmit(a,form(a,'propose'),{account:child.account});
    await go(ops,'分销商管理');let row=await readRow(panel(ops,'二级分销关系'),child.account);
    check('运营接到申请',row['状态'],'待运营审核');await channelSubmit(ops,form(ops,'approve_link'));
    await go(admin,'账号与角色');row=await readRow(panel(admin,'二级分销关系'),child.account);
    check('管理员启用前',row['状态'],'待启用');await channelSubmit(admin,form(admin,'activate'));
    check('管理员启用后',(await readRow(panel(admin,'二级分销关系'),child.account))['状态'],'已启用');
    await go(a,'渠道定价');
    for(const v of vendors){
      const f=form(a,'price');await f.locator('[name=target]').selectOption(JSON.stringify(['sku',v.sku,'USD']));
      await channelSubmit(a,f,{add:'2'});
      row=await readRow(panel(a,'下级采购价'),v.sku);
      check('一级为 '+v.sku+' 定价',[row['一级基价'],row['二级采购价']],['$10.00','$12.00']);
    }
    await go(b,'创建与导入订单');assert.equal(await b.locator('#role-nav').getByText('渠道收益').count(),0);
    await b.locator('[data-single-order]').first().click();
    for(const [key,val] of Object.entries({reference:'UAT-39',recipient:'PRIVATE-UAT',address1:'1 UAT Avenue',city:'Test City',state:'CA',postal:'90001'})) await b.locator('#single-'+key).fill(val);
    for(const [i,v] of vendors.entries()){
      if(i)await b.locator('[data-add-order-line]').click();
      const line=b.locator('#single-order-items [data-order-line]').nth(i);
      await line.locator('.single-category').selectOption(categories[i]);
      await line.locator('.single-sku').fill(v.sku);await line.locator('[data-pick-single-sku="'+v.sku+'"]').click();
      await line.locator('.single-qty').fill(i?'1':'2');
    }
    await b.locator('#single-order-type').selectOption('direct');await b.locator('#single-paid').fill('39');
    await b.locator('#single-pay-method').selectOption({label:'Bank Transfer'});
    await b.locator('#single-pay-reference').fill('UAT-B-PAY');
    await b.locator('#single-proof').setInputFiles({name:'UAT-receipt.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nmock transfer\n%%EOF')});
    console.log('二级下单摘要',await b.locator('#single-order-summary').innerText());
    assert((await b.locator('#single-order-summary').innerText()).includes('$39.00'));
    const {orderNos:[no]}=await write(b,b.locator('[data-submit-single-order]'),'/orders/actions/create');
    console.log('验收系统订单号',no);
    await go(b,'我的订单');let orderRow=b.locator('#dist-order-results tbody tr').filter({hasText:no});
    row=await readRow(b.locator('#dist-order-results'),no);
    check('二级提交订单',[row['系统订单号'],row['分销商订单号'],row['审核状态'],row['付款状态']],[no,'UAT-39','待运营审核','审核中']);
    await go(a,'我的订单');assert.equal(await a.locator('#dist-order-results tbody tr').filter({hasText:no}).count(),0);
    await go(ops,'订单管理');await ops.locator('[data-review-order-open="'+no+'"]').click();
    check('运营核对随单付款',[await ops.locator('#combined-paid').inputValue().then(Number),await ops.locator('#combined-reference').inputValue()],[39,'UAT-B-PAY']);
    await ops.locator('[data-routing-mode]').selectOption('supplier');
    for(const v of vendors)await ops.locator('[data-routing-sku="'+v.sku+'"]').selectOption(v.id);
    check('运营费用',[Number(await ops.locator('#review-operation-fee').inputValue()),Number(await ops.locator('#review-logistics-fee').inputValue())],[3,0]);
    await ops.locator('#combined-decision').selectOption('confirm');
    await write(ops,ops.locator('[data-review-order][data-decision=approve]'),'/review_order');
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
    async function refund(kind,amount,ref){
      await go(b,'我的订单');await orderRow.locator('[data-channel-order]').click();
      const f=form(b,'refund').filter({has:b.locator('[name=kind][value='+kind+']')});
      if(kind==='goods')await f.locator('[name=sku]').selectOption('CH-A');
      await channelSubmit(b,f,kind==='goods'?{qty:'1',reason:'退回一件平台仓商品'}:{amount:'1',reason:'退操作费一美元'});
      await go(ops,'订单管理');await ops.locator('[data-channel-review]').click();
      const review=form(ops,'approve_refund');
      const reviewRow=review.locator('xpath=ancestor::tr');assert.match(await reviewRow.innerText(),/待运营审核/);assert((await reviewRow.innerText()).includes(dollar(amount)));
      await channelSubmit(ops,review);
      await go(finance,'渠道收益结算');const pay=form(finance,'post_refund');
      const payRow=pay.locator('xpath=ancestor::tr');assert.match(await payRow.innerText(),/待财务退款/);assert((await payRow.innerText()).includes(dollar(amount)));
      const held=kind==='goods'?[6,0,6,6,0]:[6,-2,4,6,-2];
      await earnings(a,'一级',no,'退款待登记',['已签收',36,...held,'退款处理中']);
      await channelSubmit(finance,pay,{reference:ref,voucher:'V-'+ref});
      await go(b,'分销商往来账');
      const receipt=await readRow(panel(b,'资金流水'),ref);
      check('二级退款流水 '+ref,[receipt['类型'],receipt['金额'],receipt['记账订单 / 抵扣目标单'],receipt['状态']],
        [kind==='goods'?'售后商品退款':'售后费用退款',dollar(amount),no,'已退款']);
    }
    await refund('goods',12,'UAT-RETURN-12');
    await earnings(a,'一级',no,'退一件后',['已签收',36,6,-2,4,6,-2,'待抵扣']);
    await refund('fee',1,'UAT-FEE-1');
    for(const [p,role] of [[a,'一级'],[finance,'财务']]){
      await earnings(p,role,no,'两笔退款完成',['已签收',36,6,-2,4,6,-2,'待抵扣']);
      const transfer=await readRow(panel(p,'差价付款流水'),'UAT-A-6');
      check(role+' 原付款仍保留',[transfer['系统订单号'],transfer['整笔实付']],[no,'$6.00']);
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
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
runLocalSite(accept).then(()=>console.log('PASS seven independent workspaces, split shipments and channel refund reconciliation')).catch(e=>{console.error(e);process.exitCode=1;});
