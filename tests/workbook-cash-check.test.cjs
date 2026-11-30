const assert = require('node:assert/strict');
const {runLocalSite, signIn} = require('./helpers/local-site.cjs');
const {setupCodSite} = require('./helpers/cod-site.cjs');

async function run(origin, password) {
  const {buyer, ops, finance, read, stock, endpoint, action, create, submit, sku, date} = await setupCodSite(origin,password);
  const warehouse = await signIn(origin,'sup.warehouse.test',password);
  const parties = [['分销商',buyer],['运营',ops],['财务',finance]];
  function verify(id,actor,ref,actual,expected) {
    assert.equal(actual,expected,id+' '+actor);
    console.log('MEASURE',JSON.stringify({id,actor,ref,actual,expected}));
  }
  await stock('OPEN',1);
  const batch = {poNo:'INSPECT',sku,date,price:4,qty:10,receivedQty:10,damagedQty:1,currency:'USD',status:'已入库'};
  for(const [role,api] of [['平台库存供应商',warehouse], ['运营',ops]]) {
    const p = (await api('suppliers/catalog')).products.find(p=>p.sku===sku);
    assert.equal(p.availableQty,1,role);
  }
  await warehouse('state/changes',{changes:[{field:'purchases',key:batch.poNo,before:[],after:[batch]}],auditLogs:[]});
  for(const [role,api] of [['平台库存供应商',warehouse], ['运营',ops]]) {
    const p = (await api('suppliers/catalog')).products.find(p=>p.sku===sku);
    verify('WH01',role,batch.poNo,p.availableQty,1+10-1);
  }
  const source = await create('RECEIPT',30);
  const full = await create('FULL',10);
  const partial = await create('PARTIAL',8);
  await submit(partial,2.4,'BANK-TOPUP',true);
  await action(partial,'payment_review',{approved:true,paid:2.4});
  for(const [role,api] of parties){
    verify('AR05',role,source+' → '+full,(await read(full,api)).codShortfallCovered,6.5);
    verify('AR06',role,partial+' / BANK-TOPUP',(await read(partial,api)).codShortfallPaid,2.4);
  }
  const held = await create('CREDIT',10,false);
  await action(held,'guarantee_shipping',{mode:'credit',note:'验收担保'});
  async function credit(role,api,expected) {
    const {state} = await api('state');
    const order=state.orders.find(o=>o.orderNo===held);
    const limit=state.customers.find(c=>c.name===order.distributor).codShortfallCreditLimit;
    verify('AR07',role,held,limit-Number(order.guaranteeCreditUsed||0),expected);
  }
  for(const [role,api] of parties.slice(0,2)) await credit(role,api,15);
  async function cancel(order) {
    await buyer(endpoint(order,'request_cancel'),{reason:'买家取消'});
    await action(order,'decide_cancel',{approved:true,note:'核对资金原路'});
  }
  await cancel(held);
  for(const [role,api] of parties.slice(0,2)) await credit(role,api,30);
  await cancel(partial);
  for(const [role,api] of [parties[0],parties[2]]) {
    const row=await read(partial,api);
    verify('RF03',role,partial+' → '+source,row.cancellationRestoredBalance,6);
  }
  for(const [amount, ref] of [[4,'BANK-REFUND-1'],[6.4,'BANK-REFUND-2']]){
    await action(partial,'cancel_refund',{amount,reference:ref,method:'Bank Transfer',voucher:ref+'.pdf',note:'按银行分笔回执登记'});
    for(const [role,api] of parties){
      const row=await read(partial,api);
      verify('RF02',role,partial+' / '+ref,row.cancellationRefunds.find(p=>p.reference===ref).amount,amount);
    }
  }
  await finance(endpoint(partial,'finance_cancel_reconcile'),{});
  const current=(await buyer('state')).state.customers[0];
  const before={contact:current.contact||'',phone:current.phone||''};
  const newProfile={contact:'buyer-uat@example.test',phone:'010-0101',expected:before};
  await buyer('account/contact',newProfile);
  await buyer('account/contact',newProfile);
  await buyer('account/contact',{...newProfile,phone:'010-0202'},409);
  await ops('account/contact',newProfile,403);
  const own=(await (await signIn(origin,'distributor',password))('state')).state.customers[0];
  assert.deepEqual([own.contact,own.phone,own.codLimit],[newProfile.contact,newProfile.phone,current.codLimit]);
}
runLocalSite(run).then(()=>console.log('PASS named-account balances, currency movements, receipt and profile persistence'))
  .catch(e=>{console.error(e);process.exitCode=1;});
