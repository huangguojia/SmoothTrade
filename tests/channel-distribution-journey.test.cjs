const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {runLocalSite,signIn,proof,grantCustomerCategories}=require('./helpers/local-site.cjs');

const {channelSite,setChannelCutover}=require('./helpers/channel-site.cjs');

async function journey(origin,password,root,onReady){
  setChannelCutover(root,false);
  const [admin,ops,a,finance]=await Promise.all(['admin','operations','distributor','finance'].map(name=>signIn(origin,name,password)));
  const post=(api,action,fields={},status)=>api('channels',{action,requestId:randomUUID(),...fields},status);
  const {categories,parent,parentId,vendors,child}=await channelSite(origin,password,admin,ops);
  const b=await signIn(origin,'channel.child',password);
  assert(!(await a('state')).state.channelPortalEnabled);
  await a('channels',undefined,403);
  await post(a,'propose',{account:child.account},403);
  await post(a,'enable_portal',{parentId},403);
  await post(finance,'enable_portal',{parentId},403);
  await post(ops,'enable_portal',{parentId});
  await post(admin,'enable_portal',{parentId},409);
  assert.equal((await a('state')).state.channelPortalEnabled,true);
  assert.deepEqual((await a('channels')).wallets.map(w=>[w.parentId,w.balance]),[[parentId,0]]);
  assert.equal((await ops('channels')).portalAccounts.find(c=>c.id===parentId).by,'operations');
  const {customer:sibling}=await admin('customers',{account:'channel.sibling',name:'二级乙',password});
  await grantCustomerCategories(admin,sibling,categories);
  const c=await signIn(origin,'channel.sibling',password);
  async function attach(account){
    await post(a,'propose',{account});
    const request=(await ops('channels')).requests.find(r=>r.account===account && r.status==='待运营审核');
    await post(a,'approve_link',{id:request.id},403);
    await post(ops,'approve_link',{id:request.id});
    const pending=await signIn(origin,account,password);
    assert.equal((await pending('state')).state.skus.length,0);
    await post(admin,'activate',{id:request.id});
  }
  await post(a,'propose',{account:child.account});
  const rejectedLink=(await ops('channels')).requests.find(r=>r.account===child.account);
  await post(ops,'reject_link',{id:rejectedLink.id,reason:'补齐渠道资料'});
  assert.equal((await a('channels')).requests.find(r=>r.id===rejectedLink.id).decision,'补齐渠道资料');
  await attach(child.account);await attach(sibling.account);
  await post(admin,'enable_portal',{parentId:child.id},409);
  assert.equal((await b('state')).state.channelPortalEnabled,false);
  assert.equal((await b('channels')).portalAccounts,undefined);
  await post(a,'propose',{account:child.account},409);
  await post(b,'propose',{account:parent.account},403);
  assert.equal((await b('state')).state.skus.length,0);
  const price=(scope,key,add)=>post(a,'price',{childId:child.id,scope,key,add,currency:'USD'});
  for(const category of categories) await price('category',category,2);
  await price('sku','CH-B',0);
  assert.equal((await b('state')).state.skus.find(s=>s.sku==='CH-B').customerPrice,10);
  await price('sku','CH-B',3);
  assert.deepEqual((await b('state')).state.skus.map(s=>s.customerPrice),[12,13]);
  await price('sku','CH-B',2);
  assert.equal((await c('state')).state.skus.length,0);
  await vendors[0].api('channels',undefined,403);
  const day=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  async function purchase(ref,items,amount,buyer=b){
    const requestId=randomUUID(),file=await buyer('order-draft-proof',proof(ref,requestId));
    const input={requestId,order:{referenceNo:ref,date:day,recipientName:'Private Recipient',address1:'Secret Address',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items},
      payment:{amount,method:'Bank Transfer',reference:ref,proof:file,proofs:[file]}};
    const {orderNos}=await buyer('orders/actions/create',input);
    const retry=await buyer('orders/actions/create',input);
    assert.deepEqual(retry.orderNos,orderNos);
    return orderNos[0];
  }
  const first=await purchase('CH-BUY-1',[{sku:'CH-A',qty:2},{sku:'CH-B',qty:1}],39);
  await price('category',categories[0],3);
  const view=api=>api('channels');
  const snap=async(api,no)=>(await view(api)).sales.find(s=>s.orderNo===no);
  const order=async(api,no)=>(await api('state')).state.orders.filter(o=>o.orderNo===no);
  assert.deepEqual((await order(b,first)).map(l=>[l.qty,l.salePrice]),[[2,12],[1,12]]);
  assert.deepEqual(await order(a,first),[]);assert.deepEqual(await order(c,first),[]);
  assert.equal((await view(c)).sales.length,0);
  const buyerView=await view(b), ba=buyerView.sales[0];
  assert.equal(ba.goods,3600);
  for(const forbidden of ['base','gross','reversal','paid','net','parentId']) assert(!JSON.stringify(ba).includes('"'+forbidden+'"'));
  const parentView=JSON.stringify(await view(a));
  for(const privateData of ['Private Recipient','Secret Address','CH-BUY-1','paymentProof','paidAmount','referenceNo'])assert(!parentView.includes(privateData));
  assert(!(await b('state')).state.channelProgram);
  assert(!(await b('state')).state.channelAccounting);
  assert.equal((await ops('state')).state.channelParents[first],parent.name);
  const sample=await order(b,first);
  await b('state/changes',{changes:[{field:'orders',key:first,before:sample,after:sample}],auditLogs:[]},403);
  async function reviewAndShip(no,ref,amount,fees,units,channelOrder=true){
    const path='orders/'+no+'/actions/';
    const use=vendors.filter(v=>Object.hasOwn(units,v.sku));
    await ops(path+'review_order',{approved:true,operation:fees,logistics:0,confirmPayment:false,source:'supplier',assignments:use.map(v=>({sku:v.sku,supplierId:v.id,origin:'国内发货'}))});
    await ops(path+'payment_review',{approved:true,paid:amount,paymentReference:ref});
    for(const v of use){
      const task=(await v.api('supplier-tasks')).tasks.find(t=>t.order_no===no);
      assert.deepEqual(task.payload.items.map(i=>[i.sku,i.qty]),[[v.sku,units[v.sku]]]);
      const bill=(await v.api('suppliers/finance')).records.find(r=>r.bill.task_id===task.id).bill;
      assert.equal(bill.total_cents,units[v.sku]*v.unit*100);
      await v.api('supplier-tasks/'+task.id+'/action',{action:'ship',carrier:'UPS',trackingNo:ref+v.sku,version:task.version});
      const shipped=await snap(a,no);
      if(!channelOrder){assert.equal(shipped,undefined);continue;}
      assert.equal(shipped.available,0);
      assert.equal(shipped.fulfillmentStatus,v===use.at(-1)?'已发货':'部分发货');
    }
    await ops(path+'delivery',{});
  }
  await reviewAndShip(first,'CH-BUY-1',39,3,{'CH-A':2,'CH-B':1});
  const [legacyReceipt]=(await view(a)).legacyRetailEntries;
  assert.deepEqual([legacyReceipt.orderNo,legacyReceipt.kind,legacyReceipt.amount],[first,'receipt',3900]);
  assert(!legacyReceipt.reference.includes('CH-BUY-1'));
  for(const api of [a,finance,ops]){
    const s=await snap(api,first);assert.deepEqual([s.gross,s.net,s.available],[600,600,600]);
  }
  const firstKey=(await view(finance)).payoutKeys[parentId];
  assert.match(firstKey,/^[a-f0-9]{64}$/);
  assert.equal((await view(a)).payoutKeys,undefined);
  await post(finance,'payout',{parentId,expected:600,allocationKey:firstKey,reference:'CH-BUY-1',voucher:'WRONG'},409);
  const payout={action:'payout',requestId:randomUUID(),parentId,expected:600,allocationKey:firstKey,reference:'CH-PAY-1',voucher:'BANK-P1'};
  await Promise.all([finance('channels',payout),finance('channels',payout)]);
  assert.equal((await view(a)).payouts.length,1);
  await post(finance,'payout',{...payout,requestId:randomUUID()},409);
  await post(c,'refund',{kind:'goods',sku:'CH-A',qty:1,orderNo:first,reason:'退货'},404);
  await post(b,'refund',{kind:'goods',sku:'CH-A',qty:3,orderNo:first,reason:'退货'},422);
  async function refund(kind,field,reference){
    await post(b,'refund',{kind,...field,orderNo:first,reason:'买家售后'});
    const r=(await view(b)).refunds.findLast(x=>x.status==='待运营审核');
    assert.equal((await snap(a,first)).status,'退款处理中');
    await post(ops,'approve_refund',{id:r.id});
    const cmd={action:'post_refund',id:r.id,reference,voucher:'BANK-'+reference,requestId:randomUUID()};
    await Promise.all([finance('channels',cmd),finance('channels',cmd)]);
    await post(finance,'post_refund',{id:r.id,reference,voucher:'BANK'},409);
    return r;
  }
  const ret=await refund('goods',{sku:'CH-A',qty:1},'CH-REFUND-1');assert.equal(ret.amount,1200);
  const fee=await refund('fee',{amount:1},'CH-FEE-1');assert.equal(fee.amount,100);
  const legacyRefunds=(await view(a)).legacyRetailEntries.filter(e=>e.orderNo===first && e.kind==='repay');
  assert.deepEqual(legacyRefunds.map(e=>e.amount),[1200,100]);
  for(const api of [a,ops,finance]){
    const s=await snap(api,first);assert.deepEqual([s.gross,s.paid,s.reversal,s.net,s.available,s.status],[600,600,200,400,-200,'待抵扣']);
  }
  assert.equal((await snap(b,first)).refundAmount,1300);
  assert.deepEqual((await b('state')).state.distributorStatement.filter(r=>r.kind.startsWith('售后')).map(r=>[r.amount,r.reference]),[[12,'CH-REFUND-1'],[1,'CH-FEE-1']]);
  const fin=(await finance('finance/records')).records.find(r=>r.orderNo===first);
  assert.deepEqual([fin.receivable,fin.productCost,fin.channelExpense,fin.afterSaleRefund,fin.profit],[39,23,4,13,-1]);
  const second=await purchase('CH-BUY-2',[{sku:'CH-A',qty:2}],26);
  await reviewAndShip(second,'CH-BUY-2',26,0,{'CH-A':2});
  await post(b,'refund',{kind:'fee',amount:1,orderNo:first,reason:'费用待核'});
  const pending=(await view(b)).refunds.at(-1);
  assert.equal((await snap(finance,first)).available,-200);
  await post(ops,'reject_refund',{id:pending.id,reason:'该费用已核实'});
  await post(finance,'payout',{parentId,expected:600,reference:'CH-PAY-2',voucher:'BANK-P2'},409);
  const offsetKey=(await view(finance)).payoutKeys[parentId];
  assert.notEqual(firstKey,offsetKey);
  const offset={action:'payout',requestId:randomUUID(),parentId,expected:400,allocationKey:offsetKey,reference:'CH-PAY-2',voucher:'BANK-P2'};
  for(const allocationKey of [undefined,firstKey]){
    const result=await finance('channels',{...offset,requestId:randomUUID(),allocationKey},409);
    assert.match(result.error,/分摊已变化/);
  }
  await post(finance,'payout',{...offset,requestId:randomUUID(),reference:'CH-PAY-1'},409);
  await Promise.all([finance('channels',offset),finance('channels',offset)]);
  await finance('channels',offset);
  await finance('channels',{...offset,requestId:randomUUID()},409);
  const settled=await view(a);
  assert.deepEqual(settled.payouts.map(p=>[p.reference,p.amount]),[['CH-PAY-1',600],['CH-PAY-2',400]]);
  assert.deepEqual(settled.payouts[0].allocations,[{orderNo:first,amount:600}]);
  assert.deepEqual(settled.payouts[1].allocations,[{orderNo:first,amount:-200},{orderNo:second,amount:600}]);
  assert.deepEqual((await view(finance)).payouts,settled.payouts);
  assert.deepEqual(settled.sales.map(s=>[s.net,s.paid,s.available]),[[400,400,0],[600,600,0]]);
  assert.equal((await view(c)).refunds.length,0);assert.equal((await view(b)).payouts.length,0);
  const draft={referenceNo:'CH-REJECT',date:day,recipientName:'Private Recipient',address1:'Secret Address',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items:[{sku:'CH-B',qty:2}]};
  await c('orders/actions/create',{requestId:randomUUID(),order:draft},422);
  const created=await b('orders/actions/create',{requestId:randomUUID(),order:draft});
  const rejected=created.orderNos[0],path='orders/'+rejected+'/actions/';
  await ops(path+'review_order',{approved:false,note:'核对数量'});
  await price('sku','CH-B',5);
  await b(path+'update_rejected',{...draft,items:[{sku:'CH-B',qty:1}]});
  const resubmitted=await snap(a,rejected);
  assert.deepEqual([resubmitted.items[0].price,resubmitted.goods,resubmitted.available],[12,1200,0]);
  await ops(path+'review_order',{approved:true,operation:0,logistics:0,source:'supplier',assignments:[{sku:'CH-B',supplierId:vendors[1].id,origin:'国内发货'}]});
  await b(path+'request_cancel',{reason:'取消未付款订单'});
  await ops(path+'decide_cancel',{approved:true,note:'核实原单资金'});
  const cancelled=await snap(a,rejected);
  assert.deepEqual([cancelled.gross,cancelled.available,cancelled.status],[0,0,'已取消']);
  const db=new DatabaseSync(join(root,'db','profitflow.db'),{readOnly:true});
  try {
    const audit=db.prepare("SELECT detail, COUNT(*) AS n FROM audit_events WHERE action LIKE '渠道业务 %' GROUP BY detail HAVING COUNT(*)>1").all();
    assert.deepEqual(audit,[]);
    for(const id of [payout.requestId,offset.requestId]){
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE detail=?').get(id).n,1);
    }
  } finally {db.close();}
  const sku='CH-B';
  const own=await purchase('PARENT-OWN',[{sku,qty:1}],10,a);
  await reviewAndShip(own,'PARENT-OWN',10,0,{[sku]:1},false);
  assert.equal((await order(a,own))[0].fulfillmentStatus,'已签收');
  assert.equal((await order(a,own))[0].salePrice,10);
  assert.deepEqual(await order(b,own),[]);
  assert.equal(await snap(finance,own),undefined);
  console.log('OR11 一级自购独立签收',own,'采购额', (await order(a,own))[0].salePrice);
  if(onReady) await onReady({origin,password,first,parent,child});
}
module.exports={journey};
if(require.main===module)runLocalSite(journey).then(()=>console.log('PASS channel pricing, independent purchases, split shipments, payout, refunds and offset')).catch(e=>{console.error(e);process.exitCode=1;});
