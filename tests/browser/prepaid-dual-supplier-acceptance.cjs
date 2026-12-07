// One fresh order, from two supplier file uploads through settlement of both bills.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {runLocalSite,signIn,grantCustomerCategories,setupCategoryAccess} = require('../helpers/local-site.cjs');
const {accept} = require('./channel-prepaid.cjs');
const {go,write,check,readRow,dollar} = require('./workspace-helpers.cjs');
const {readParentStatement} = require('./parent-earnings-helpers.cjs');
const {acceptSupplierSettlements} = require('./supplier-settlement-round.cjs');

async function prepare(origin,password) {
  const admin = await signIn(origin,'admin',password);
  const a = await signIn(origin,'distributor',password);
  const ops = await signIn(origin,'operations',password);
  const {state} = await admin('state'), parent=state.customers[0];
  const vendors = [
    {name:'国内货盘',sku:'CH-A',username:'sup.r1.self',unit:8,qty:2,type:'self_operated',mode:'platform'},
    {name:'外部货盘',sku:'CH-B',username:'sup.r1.ext',unit:7,qty:1,type:'external',mode:'external'},
  ];
  const categories=vendors.map(v=>v.name);
  await setupCategoryAccess(admin,state,categories,parent);
  for(const v of vendors) {
    const {id}=await admin('suppliers',{username:v.username,name:v.name,password,categories:[v.name],
      supplierType:v.type,inventoryMode:v.mode});
    v.id=id;
    v.api=await signIn(origin,v.username,password);
    await admin('suppliers/shipping-rates',{supplierId:id,origin:'国内发货',shipping:0,currency:'USD',version:0});
    await admin('category-fees',{category:v.name,settings:{operation:3,logistics:0},expected:null,reason:'双供应商验收'});
  }
  await admin('channels',{action:'enable_portal',parentId:parent.id,requestId:randomUUID()});
  const account='buyer.r1@example.test';
  await a('channels',{action:'create_child',account,name:'验收二级',password,requestId:randomUUID()});
  const b=await signIn(origin,account,password);
  const child=(await b('state')).state.customers[0];
  await grantCustomerCategories(admin,child,categories);
  return {vendors,child,ops,parentApi:a,childApi:b};
}

async function importAndReview(opsPage,operator,vendors) {
  for(const v of vendors) {
    await go(v.page,'商品与 SKU');
    const extra=v.type==='self_operated';
    const csv='SKU,产品名称,品类,币种,供货价'+(extra?',参考采购成本,成本币种':'')+'\r\n'
      +[v.sku,v.sku,v.name,'USD',v.unit,...(extra?[5,'USD']:[])].join(',');
    await v.page.locator('#file-supplier-sku').setInputFiles({name:v.sku+'.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
    await v.page.locator('[data-submit-sku-batch]').click();
    await v.page.locator('#supplier-sku-import [data-sku-review-list]').waitFor();
    assert.equal((await v.api('suppliers/catalog')).products.length,0);
  }
  await go(opsPage,'SKU 管理');
  await opsPage.locator('[data-sku-review-list]').click();
  const pending=(await operator('suppliers/sku-requests')).requests;
  assert.equal(pending.length,2);
  for(const v of vendors) {
    const r=pending.find(row=>row.sku===v.sku);
    check('运营收到导入申请 '+v.sku,[r.supplierId,r.status],[v.id,'待审核']);
    await opsPage.locator('[data-sku-request="'+r.id+'"]').click();
    const f=opsPage.locator('#sku-decision-form');
    await f.locator('[name=customerPrice]').fill('10');
    await write(opsPage,f.locator('[value=approve]'),'/review');
    await opsPage.locator('#sku-request-filter').waitFor();
    const {products}=await v.api('suppliers/catalog');
    check('供应商正式货盘',[products.length,products[0].sku,products[0].supplyPrice],[1,v.sku,v.unit]);
  }
}

async function stock(operator,vendors,expected) {
  const {products}=await operator('suppliers/catalog');
  check('运营货盘可用量（自营、外部）',vendors.map(v=>products.find(p=>p.sku===v.sku).availableQty),[expected,null]);
  for(const v of vendors) {
    const own=(await v.api('suppliers/catalog')).products;
    assert.equal(own.length,1);
    assert.equal(own[0].availableQty,v.mode==='platform'?expected:null);
  }
}

async function ship(v,no) {
  const page=v.page;
  await go(page,'订单管理');
  const table=page.locator('.supplier-orders-table');
  const row=await readRow(table,no);
  check(v.name+' 待发货',[row['发货状态'],row['账单金额'].split(/\s/)[0]],['待上传物流',dollar(v.unit*v.qty)]);
  assert(row['SKU / 数量'].includes(v.sku+' × '+v.qty));
  assert(!row['SKU / 数量'].includes(v.sku==='CH-A'?'CH-B':'CH-A'));
  await table.locator('tr').filter({hasText:no}).locator('[data-supplier-task]').click();
  await page.locator('#unified-carrier').selectOption({label:'UPS'});
  const tracking='UAT-'+no+'-'+v.sku;
  await page.locator('#unified-tracking').fill(tracking);
  await write(page,page.locator('[data-unified-submit="ship"]'),'/action');
  return tracking;
}

async function restock(v,date) {
  await go(v.page,'采购入库');
  const [picker]=await Promise.all([v.page.waitForEvent('filechooser'),v.page.getByRole('button',{name:'导入采购'}).click()]);
  const csv='采购单号,日期,SKU,采购数量,实际采购价,币种,采购状态\r\nUAT-RESTOCK-3,'+date+','+v.sku+',3,5,USD,已入库';
  await picker.setFiles({name:'入库.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await v.page.locator('#purchase-import-result').getByText(/导入完成/).waitFor();
}

async function run(origin,password) {
  const {vendors,child,ops:operator,parentApi,childApi}=await prepare(origin,password);
  await accept(origin,password,{vendors,child},{fundedScenario:async ctx=>{
    const {a,b,ops,finance,s1,s2,submit,checkFunds,purchase,review}=ctx;
    vendors[0].page=s1;vendors[1].page=s2;
    const admin=await ops.context().browser().newPage({locale:'zh-CN'});
    assert((await admin.request.post(origin+'/api/login',{data:{username:'admin',password}})).ok());
    await admin.goto(origin);await go(admin,'供应商管理');
    for(const v of vendors) {
      await admin.locator('[data-supplier-account="'+v.id+'"]').click();
      check('管理员 '+v.name+' 库存方式',await admin.locator('#sup-inventory-mode').inputValue(),v.mode);
      await admin.locator('#close-drawer').click();
    }
    await importAndReview(ops,operator,vendors);
    for(const v of vendors) await parentApi('channels',{action:'price',childId:child.id,scope:'category',
      key:v.name,add:2,currency:'USD',requestId:randomUUID()});
    await stock(operator,vendors,0);
    await go(finance,'渠道收益结算');
    await submit(finance,'topup',{amount:33,reference:'UAT-R1-DEP-33',voucher:'模拟充值'});
    const wallets=async values=>{
      for(const [p,menu] of [[a,'My Portal'],[finance,'渠道收益结算']]) await checkFunds(p,menu,values.map(dollar));
      console.log('A 与财务可用/冻结/账面',values.join('/'));
    };
    await wallets([33,0,33]);
    const no=await purchase('UAT-DUAL-FROM-IMPORT');
    console.log('新单',no);
    const overview=async (confirmed,outstanding)=>{
      await go(b,'业务概览');
      for(const [key,amount] of [['confirmed',confirmed],['outstanding',outstanding]]) {
        const card=b.locator('[data-purchase-amount="'+key+'"]');
        check('B 概览 '+key,await card.locator('strong').innerText(),dollar(amount));
        await card.click();
        const row=b.locator('.purchase-amount-row').filter({hasText:no});
        assert.equal(await row.locator('[data-purchase-contribution]').innerText(),dollar(amount));
        await b.locator('#close-drawer').click();
      }
    };
    await overview(0,39);await wallets([0,33,33]);
    await submit(a,'parent_receipt',{amount:39,reference:'UAT-R1-BUY-39',voucher:'模拟收款'});
    await overview(0,0);await wallets([0,33,33]);
    await go(ops,'订单管理');
    const pending=ops.locator('#ops-order-results tbody tr').filter({hasText:no});
    const payment=await pending.locator('.ops-review-payment .status').last().innerText();
    check('运营收款状态（A 收款后、审核前）',payment,'一级已收款');
    assert((await pending.innerText()).includes('订单费用已随预存款冻结'));
    await pending.locator('[data-order-detail]').click();
    const paymentField=ops.locator('#drawer-content .purchase-summary-grid div').filter({has:ops.getByText('付款',{exact:true})});
    check('运营原单付款状态',await paymentField.locator('strong').innerText(),'一级已收款');
    await ops.locator('#close-drawer').click();
    await review(no,true);
    await overview(39,0);await wallets([0,0,0]);
    const verifyEarnings=async()=>{
      const e=await readParentStatement(a,no);
      check('A 订单实收/平台扣/净收益',[e['一级已收'],e['平台已扣'],e['一级净差价']],['$39.00','$33.00','$6.00']);
      await go(finance,'渠道收益结算');
      const f=await readRow(ctx.panel(finance,'二级收退款与订单对账'),no);
      check('财务订单实收/平台扣/净收益',[f['一级已收'],f['平台已扣'],f['一级净差价']],['$39.00','$33.00','$6.00']);
    };
    await verifyEarnings();
    const [own,ext]=vendors;
    const fulfillment=(await operator('supplier-tasks?view=fulfillment')).fulfillment.filter(r=>r.orderNo===no);
    assert.equal(fulfillment.length,2);
    await go(ops,'供应商履约');
    for(const v of vendors){
      const r=fulfillment.find(r=>r.supplierId===v.id);
      check('运营缺货 '+v.name,r.shortages,v===own?[{sku:v.sku,required:2,available:0,missing:2}]:[]);
      const row=ops.locator('tr').filter({has:ops.locator('[data-supplier-task="'+r.taskId+'"]')});
      const text=await row.innerText();
      if(v===own)assert.match(text,/CH-A · 需 2，可用 0，缺 2/);
      else { assert(text.includes('外部系统管理库存'));assert(!text.includes('库存不足')); }
    }
    const track1=await ship(ext,no);await stock(operator,vendors,0);
    await go(b,'我的订单');
    let buyer=await readRow(b.locator('#dist-order-results'),no);
    check('B 首包履约',buyer['履约状态'],'部分发货');assert(buyer['物流'].includes(track1));
    await go(ops,'订单管理');
    const opRow=ops.locator('#ops-order-results tbody tr').filter({hasText:no});
    assert((await opRow.innerText()).includes('部分发货'));
    assert.equal(await opRow.locator('[data-confirm-delivery]').count(),0);
    const task=(await own.api('supplier-tasks')).tasks.find(t=>t.order_no===no);
    const denied=await own.api('supplier-tasks/'+task.id+'/action',{action:'ship',carrier:'UPS',trackingNo:'UAT-FAILED',version:task.version},409);
    assert.match(denied.error,/可用库存 0/);
    console.log('自营缺货发货被拒',denied.error);
    await restock(own,buyer['订单日期']);await stock(operator,vendors,3);
    const track2=await ship(own,no);await stock(operator,vendors,1);
    await go(ops,'订单管理');
    for(const tracking of [track1,track2])assert((await opRow.innerText()).includes(tracking));
    await write(ops,opRow.locator('[data-confirm-delivery]'),'/delivery');
    await go(b,'我的订单');buyer=await readRow(b.locator('#dist-order-results'),no);
    check('B 整单签收',buyer['履约状态'],'已签收');
    const settled=await acceptSupplierSettlements(ctx,no,vendors);
    await verifyEarnings();await stock(operator,vendors,1);
    const {walletEntries}=await parentApi('channels');
    const entries=walletEntries.filter(e=>e.orderNo===no).map(e=>[e.kind,e.amount]).sort();
    check('原单渠道流水（美分）',entries,[['charge',3300],['hold',3300],['receipt',3900]]);
    for(const v of vendors) {
      const {batches}=await v.api('supplier-settlements');
      assert.equal(batches.length,1);
      const batch=batches[0];
      const businessDate=new Date(batch.created_at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
      check(v.name+' 结算单业务日',batch.id.split('-')[1],businessDate.replaceAll('-',''));
      const issues=(await v.api('state')).state.orders.filter(o=>o.taskId);
      check(v.name+' 出库件数和成本（美分）',issues.map(r=>[r.sku,r.qty,r.costCents]),v===own?[[v.sku,2,1000]]:[]);
    }
    console.log('PASS 双供应商同一预存款订单从导入至结清',no,track1,track2);
    const secondReturn=process.argv.includes('--offset-second-return');
    const bankReturn=secondReturn||process.argv.includes('--offset-bank-return');
    const reapprove=bankReturn||process.argv.includes('--reapprove-return');
    const withOffset=reapprove||process.argv.includes('--offset-return');
    if(process.argv.includes('--after-sale') || process.argv.includes('--receive-return') || withOffset){
      const {acceptSettledReturn}=require('./prepaid-dual-supplier-return.cjs');
      const api={a:parentApi,b:childApi,ops:operator,finance:await signIn(origin,'finance',password)};
      await acceptSettledReturn(ctx,api,no,vendors,settled);
      if(process.argv.includes('--receive-return') || withOffset){
        const {acceptPhysicalReturn}=require('./supplier-physical-return.cjs');
        await acceptPhysicalReturn(origin,password,no);
        if(withOffset){
          const next=await require('./supplier-return-offset.cjs').acceptReturnOffset(origin,password,no,undefined,{stopBeforePayment:reapprove});
          if(reapprove)await require('./supplier-return-reapproval.cjs').acceptReturnReapproval(origin,password,no,next,{stopAfterPayment:bankReturn});
          if(bankReturn)await require('./supplier-return-offset-bank.cjs').acceptOffsetBankReturn(origin,password,no,next,{stopAfterRepayment:secondReturn});
          if(secondReturn)await require('./supplier-offset-second-return.cjs').acceptOffsetSecondReturn(origin,password,no,next);
        }
      }
    }
  }});
}
runLocalSite(run).catch(e=>{console.error(e);process.exitCode=1;});
