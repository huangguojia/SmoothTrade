const assert=require('node:assert/strict');
const {go,write,readRow,check,dollar}=require('./workspace-helpers.cjs');

async function settlementTab(page,role,tab){
  await go(page,role==='供应商'?'财务中心':'供应商结算');
  await page.locator('[data-settlement-tab="'+tab+'"]').click();
  await page.locator('#settlement-sync').getByText('已更新',{exact:true}).waitFor();
  return page.locator('#settlement-content');
}

async function acknowledgeBill(v,no){
  await go(v.page,'订单管理');
  const orders=v.page.locator('.supplier-orders-table');
  const row=await readRow(orders,no);
  check(v.name+' 签收后货款核对',[row['发货状态'],row['货款状态'],row['账单金额'].split(/\s/)[0]],['已签收','待核对',dollar(v.amount)]);
  const open=orders.locator('tr').filter({hasText:no}).locator('[data-supplier-task]');
  const task=await open.getAttribute('data-supplier-task');
  await open.click();
  await write(v.page,v.page.locator('[data-unified-submit="acknowledge"]'),'/suppliers/finance/'+task);
}

async function createBatch(v,no){
  const content=await settlementTab(v.page,'供应商','available');
  const row=await readRow(content,no);
  check(v.name+' 可结算',[row['供应商'],row['应结金额'],row['到期状态']],[v.name,dollar(v.amount),'已到期']);
  await content.getByRole('checkbox',{name:'选择订单 '+no,exact:true}).check();
  await content.locator('[data-settlement-preview]').click();
  check(v.name+' 申请预览',await v.page.locator('#drawer-content .supplier-unified-total strong').innerText(),dollar(v.amount));
  const {id}=await write(v.page,v.page.locator('[data-settlement-create]'),'/supplier-settlements/create');
  assert(id);v.id=id;
  console.log('供应商结算单',v.name,no,id);
}

const stages={
  '待审核':[false,false], '待付款':[false,false], '待确认到账':[true,false], '已结清':[true,true]
};

async function openBatch(page,content,id){
  await content.locator('[data-settlement-open="'+id+'"]').click();
  await page.locator('#action-drawer.show #drawer-title').getByText(id,{exact:true}).waitFor();
  return page.locator('#action-drawer.show #settlement-detail');
}

async function checkBatches(page,role,visible,states,no){
  const content=await settlementTab(page,role,'batches');
  await page.locator('#settlement-query').fill(no);
  check(role+' 按原单查询结算单',await content.locator('[data-settlement-open]').count(),visible.length);
  for(const v of visible){
    const state=states.get(v);
    const [paid,received]=stages[state];
    const expected=[v.amount,paid?v.amount:0,paid?0:v.amount,received?v.amount:0].map(dollar);
    const row=await readRow(content,v.id);
    check(role+' '+v.name+' 列表',[row['供应商'],row['状态'],row['总金额'],row['已付 / 剩余 / 到账'].replace(/\s+/g,' ').trim()],
      [v.name,state,expected[0],expected[1]+' 剩余 '+expected[2]+' 已确认到账 '+expected[3]]);
    const detail=await openBatch(page,content,v.id);
    check(role+' '+v.name+' '+state+' 应结/已付/剩余/到账',await detail.locator('.settlement-detail-totals strong').allInnerTexts(),expected);
    const item=detail.locator('section.drawer-section').filter({has:page.getByRole('heading',{name:new RegExp(no)})});
    assert((await item.innerText()).includes(v.sku+' × '+v.qty));
    assert((await item.innerText()).includes('已分摊付款 '+expected[1]));
    check(role+' '+v.name+' 审核/付款/确认入口',await Promise.all(['approve','pay','confirm'].map(action=>detail.locator('[data-settlement-action="'+action+'"]').count())),
      [Number(role==='运营'&&state==='待审核'),Number(role==='财务'&&state==='待付款'),Number(role==='供应商'&&state==='待确认到账')]);
    if(paid){
      const payment=detail.locator('article.settlement-payment').filter({hasText:v.reference});
      await payment.getByRole('link',{name:'付款凭证 1 · '+v.reference+'.pdf'}).waitFor();
      await payment.locator('[data-payment-allocations] summary').click();
      check(role+' 本笔付款分摊',await payment.locator('[data-payment-allocations] p').allInnerTexts(),[no+' · '+dollar(v.amount)]);
    }
    await page.locator('#close-drawer').click();
  }
}

async function applyAction(page,role,v,action){
  const content=await settlementTab(page,role,'batches');
  const detail=await openBatch(page,content,v.id);
  if(action==='pay'){
    check(v.name+' 财务本次付款',Number(await detail.locator('#settlement-pay-amount').inputValue()),v.amount);
    await detail.locator('#settlement-pay-reference').fill(v.reference);
    await detail.locator('#settlement-pay-file').setInputFiles({name:v.reference+'.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nUAT '+v.reference+'\n%%EOF')});
  }
  await write(page,detail.locator('[data-settlement-action="'+action+'"]'),'/supplier-settlements/'+v.id+'/action');
}

async function acceptSupplierSettlements({s1,s2,ops,finance},no,vendors){
  const suppliers=[
    {page:s1,name:'国内货盘',sku:vendors[0].sku,qty:2,amount:16,reference:'UAT-SUP-A-16'},
    {page:s2,name:'外部货盘',sku:vendors[1].sku,qty:1,amount:7,reference:'UAT-SUP-B-7'}
  ];
  const staff=[[ops,'运营'],[finance,'财务']];
  for(const v of suppliers)await acknowledgeBill(v,no);
  for(const [page,role] of staff){
    const content=await settlementTab(page,role,'available');
    await page.locator('#settlement-query').fill(no);
    for(const v of suppliers){
      const row=await readRow(content,v.name);
      check(role+' 原单应付 '+v.name,[row['订单号'],row['应结金额']],[no,dollar(v.amount)]);
    }
  }
  const [a,b]=suppliers;
  const states=new Map();
  async function inspect(){
    for(const [page,role] of staff)await checkBatches(page,role,[...states.keys()],states,no);
    for(const v of suppliers)await checkBatches(v.page,'供应商',states.has(v)?[v]:[],states,no);
  }
  for(const v of suppliers){
    await createBatch(v,no);states.set(v,'待审核');
    await inspect();
  }
  assert.notEqual(a.id,b.id);
  for(const v of suppliers){
    await applyAction(ops,'运营',v,'approve');states.set(v,'待付款');
    await inspect();
  }
  for(const v of suppliers){
    await applyAction(finance,'财务',v,'pay');states.set(v,'待确认到账');
    await inspect();
  }
  for(const v of [b,a]){
    await applyAction(v.page,'供应商',v,'confirm');states.set(v,'已结清');
    await inspect();
  }
  for(const [p,role,visible] of [[ops,'运营',suppliers],[finance,'财务',suppliers],[s1,'供应商',[a]],[s2,'供应商',[b]]]){
    const records=await settlementTab(p,role,'payments');
    await p.locator('#settlement-query').fill(no);
    check(role+' 按原单回查付款流水笔数',await records.locator('[data-focus-payment]').count(),visible.length);
    for(const v of visible){
      const row=await readRow(records,v.reference);
      check(role+' 到账流水',[row['结算单 / 流水'].replace(/\s+/g,' ').trim(),row['付款金额'],row['到账状态']],[v.id+' '+v.reference,dollar(v.amount),'已到账']);
    }
    await p.locator('[data-settlement-tab="available"]').click();
    check(role+' 已结清原单可再结算笔数',await records.locator('tbody tr').filter({hasText:no}).count(),0);
  }
  return suppliers;
}
module.exports={acceptSupplierSettlements,settlementTab,acknowledgeBill,createBatch,openBatch,checkBatches};
