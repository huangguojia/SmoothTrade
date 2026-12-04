const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {runLocalSite,signIn,proof}=require('./helpers/local-site.cjs');
const {channelSite,setChannelCutover}=require('./helpers/channel-site.cjs');

async function setup(origin,password){
  const [admin,ops,a,finance]=await Promise.all(['admin','operations','distributor','finance'].map(name=>signIn(origin,name,password)));
  const {categories,parentId,vendors,child}=await channelSite(origin,password,admin,ops);
  const b=await signIn(origin,child.account,password);
  const post=(api,action,fields={},status)=>api('channels',{action,requestId:randomUUID(),...fields},status);
  await post(a,'propose',{account:child.account});
  const {id}=(await ops('channels')).requests.at(-1);
  await post(ops,'approve_link',{id});await post(admin,'activate',{id});
  for(const key of categories){
    await admin('category-fees',{category:key,settings:{operation:3,logistics:0},expected:null,reason:'预存款验收'});
    await post(a,'price',{childId:child.id,scope:'category',key,add:2,currency:'USD'});
  }
  const draft={date:'2026-01-01',recipientName:'样单',address1:'1 Test Rd',city:'City',state:'CA',postalCode:'90001',country:'US',cod:false,items:[{sku:'CH-A',qty:2},{sku:'CH-B',qty:1}]};
  const review={approved:true,operation:3,logistics:0,assignments:vendors.map(v=>({sku:v.sku,supplierId:v.id,origin:'国内发货'}))};
  return {admin,ops,a,finance,b,parentId,vendors,post,draft,review,child};
}
async function journey(origin,password,root){
  const {ops,a,finance,b,parentId,vendors,post,draft,review}=await setup(origin,password);
  const create=(ref)=>({order:{...draft,referenceNo:ref},requestId:randomUUID()});
  const intake=(cmd,status)=>b('orders/actions/create',cmd,status);
  const bank=(reference,amount)=>({reference,amount,voucher:'V-'+reference});
  const action=(api,no,name,body,status)=>api('orders/'+no+'/actions/'+name,body,status);
  const view=(api)=>api('channels');
  async function funds(available,frozen){
    for(const api of [a,finance]){
      const w=(await view(api)).wallets[0];
      assert.deepEqual([w.available,w.frozen,w.balance],[available,frozen,available+frozen]);
    }
  }
  async function ship(no){
    for(const v of vendors){
      const task=(await v.api('supplier-tasks')).tasks.find(t=>t.order_no===no);
      assert.equal((await v.api('suppliers/finance')).records.find(r=>r.bill.task_id===task.id).bill.total_cents,v.sku==='CH-A'?1600:700);
      await v.api('supplier-tasks/'+task.id+'/action',{action:'ship',version:task.version,carrier:'UPS',trackingNo:no+v.sku});
    }
    await action(ops,no,'delivery',{});
  }
  setChannelCutover(root,false);
  const historical=create('旧单');
  const file=await b('order-draft-proof',proof('OLD',historical.requestId));
  historical.payment={amount:39,reference:'OLD-39',method:'Bank Transfer',proof:file,proofs:[file]};
  const [old]=(await intake(historical)).orderNos;
  setChannelCutover(root,true);
  await action(ops,old,'review_order',{...review,confirmPayment:true,paid:39,paymentReference:'OLD-39'});
  await ship(old);
  const keys=(await view(finance)).payoutKeys;
  await post(finance,'payout',{parentId,expected:600,allocationKey:keys[parentId],...bank('OLD-6',6)});
  await funds(0,0);
  const cmd=create('新单');
  assert.match((await intake(cmd,409)).error,/余额不足|预存款不足/);
  assert.equal((await view(b)).walletSales.length,0);
  await post(a,'topup',{parentId,...bank('FAKE',100)},403);
  const topup={action:'topup',requestId:randomUUID(),parentId,...bank('DEP-33',33)};
  await Promise.all([finance('channels',topup),finance('channels',topup)]);
  await post(finance,'topup',{parentId,...bank('dep-33',33)},409);
  const batch=['批量甲','批量乙'].flatMap(importGroup=>draft.items.map(item=>({...draft,...item,importGroup,referenceNo:importGroup})));
  assert.match((await b('orders/actions/import',{requestId:randomUUID(),lines:batch},409)).error,/预存款不足/);
  await funds(3300,0);assert.equal((await view(b)).walletSales.length,0);
  // Both buyers' requests compete for the only USD 33: read/modify/write must be atomic.
  const concurrent=create('另一单');
  const responses=await Promise.allSettled([intake(cmd),intake(concurrent)]);
  assert.equal(responses.filter(r=>r.status==='fulfilled').length,1);
  assert.match(responses.find(r=>r.status==='rejected').reason.message,/409.*预存款不足/);
  const idx=responses.findIndex(r=>r.status==='fulfilled'),winner=[cmd,concurrent][idx],next=[cmd,concurrent][1-idx];
  const [rejected]=responses[idx].value.orderNos;
  await intake(winner);await funds(0,3300);
  await action(ops,rejected,'review_order',review,409);
  await action(ops,rejected,'review_order',{approved:false,note:'收件信息有误'});
  await funds(3300,0);
  await action(ops,rejected,'review_order',{approved:false,note:'重复驳回'},409);
  const [no]=(await intake(next)).orderNos;await funds(0,3300);
  await action(b,rejected,'update_rejected',draft,409);await funds(0,3300);
  const holdId=async(no)=>(await view(a)).walletSales.find(s=>s.orderNo===no).holdId;
  const staleHold=await holdId(rejected);
  const receipt={action:'parent_receipt',requestId:randomUUID(),orderNo:no,holdId:await holdId(no),...bank('BUY-39',39)};
  await post(b,'parent_receipt',{orderNo:no,...bank('FAKE',39)},403);
  await post(a,'parent_receipt',{orderNo:no,...bank('WRONG',33)},422);
  await Promise.all([a('channels',receipt),a('channels',receipt)]);
  await action(ops,no,'review_order',{...review,operation:4},409);
  await action(ops,no,'review_order',review);
  await action(ops,no,'review_order',review,409);
  await funds(0,0);
  const get=async(api)=>(await view(api)).walletSales.find(s=>s.orderNo===no);
  for(const api of [finance,a]){
    const s=await get(api);assert.deepEqual([s.due,s.received,s.charged,s.net,s.reserved],[3900,3900,3300,600,0]);
  }
  await ship(no);
  await post(b,'refund',{orderNo:no,kind:'goods',sku:'CH-A',qty:1,reason:'退一件'});
  const {id}=(await view(b)).refunds.at(-1);
  await post(ops,'approve_refund',{id});
  await post(ops,'approve_refund',{id},409);
  await funds(1000,0);
  for(const api of [a,b,finance]){
    const s=await get(api);
    assert.deepEqual([s.received,s.refunded,s.outstanding,s.status],[3900,0,1200,'待一级退款']);
    if(api!==b)assert.deepEqual([s.charged,s.credits,s.net],[3300,1000,400]);
  }
  await post(finance,'post_refund',{id,...bank('NO-FIN',12)},409);
  await post(a,'parent_refund',{id,...bank('WRONG-10',10)},422);
  const repay={action:'parent_refund',requestId:randomUUID(),id,...bank('RET-12',12)};
  await Promise.all([a('channels',repay),a('channels',repay)]);
  await post(a,'parent_refund',{id,...bank('RET-AGAIN',12)},409);
  for(const api of [a,b,finance]){
    const s=await get(api);
    assert.deepEqual([s.received,s.refunded,s.outstanding],[3900,1200,0]);
    if(api!==b)assert.deepEqual([s.charged-s.credits,s.net,s.received-s.refunded-(s.charged-s.credits)],[2300,400,400]);
  }
  const buyer=await view(b);
  assert.deepEqual(buyer.walletEntries.map(e=>e.amount),[3900,1200]);assert.deepEqual(buyer.wallets,[]);
  assert.doesNotMatch(JSON.stringify(await get(b)),/"(?:base|cost|charged|credits|net|reserved)"/);
  const stmt=(await b('state')).state.distributorStatement.filter(r=>r.orderNo===no);
  assert.deepEqual(stmt.map(r=>[r.reference,r.amount]),[['BUY-39',39],['RET-12',12]]);
  const ledger=(await view(finance)).walletEntries.filter(e=>e.orderNo===no);
  for(const [kind,source] of [['charge','hold'],['credit','charge'],['repay','receipt']])
    assert.equal(ledger.find(e=>e.kind===kind).sourceId,ledger.find(e=>e.kind===source).id);
  const fin=(await finance('finance/records')).records.find(r=>r.orderNo===no);
  assert.deepEqual([fin.receivable,fin.settled,fin.cashReceived,fin.productCost,fin.afterSaleRefund,fin.channelExpense],[33,33,0,23,10,0]);
  assert.deepEqual((await view(finance)).payouts.map(p=>[p.amount,p.allocations]),[[600,[{orderNo:old,amount:600}]]]);
  await funds(1000,0);
  // Resubmit the rejected order, then reject after A already collected; keep both retail receipts traceable.
  await post(finance,'topup',{parentId,...bank('DEP-23',23)});
  await action(b,rejected,'update_rejected',draft);
  await post(a,'parent_receipt',{orderNo:rejected,holdId:staleHold,...bank('STALE-39',39)},409);
  await post(a,'parent_receipt',{orderNo:rejected,holdId:await holdId(rejected),...bank('REJECT-39',39)});
  await action(ops,rejected,'review_order',{approved:false,note:'重新核实地址'});
  await funds(3300,0);
  await action(b,rejected,'update_rejected',draft,409);
  const cancellation=(await view(a)).refunds.at(-1);
  await post(a,'parent_refund',{id:cancellation.id,...bank('REJECT-REFUND',39)});
  await action(b,rejected,'update_rejected',draft);
  await post(a,'parent_receipt',{orderNo:rejected,holdId:await holdId(rejected),...bank('CANCEL-39',39)});
  await action(ops,rejected,'review_order',review);
  await action(b,rejected,'request_cancel',{reason:'取消未发货订单'});
  await action(ops,rejected,'decide_cancel',{approved:true,note:'同意'});
  await funds(3300,0);
  await post(a,'parent_refund',{id:(await view(a)).refunds.at(-1).id,...bank('CANCEL-REFUND',39)});
  await funds(3300,0);
  const cancelled=(await view(a)).walletSales.find(s=>s.orderNo===rejected);
  assert.deepEqual([cancelled.received,cancelled.refunded,cancelled.charged,cancelled.credits,cancelled.net],[7800,7800,3300,3300,0]);
  await post(b,'refund',{orderNo:no,kind:'fee',amount:1,reason:'退一美元操作费'});
  const feeId=(await view(ops)).refunds.at(-1).id;
  await post(ops,'approve_refund',{id:feeId});
  await post(a,'parent_refund',{id:feeId,...bank('FEE-1',1)});
  await funds(3400,0);
  assert.deepEqual([(await get(a)).net,(await get(finance)).credits,(await get(b)).refunded],[400,1100,1300]);
  console.log('PASS $39 prepaid, $33 reserved/debited, $12 retail / $10 wholesale return, $4 net; legacy payout, insufficient funds, retries, rejection and cancellation');
}
module.exports={setup,journey};
if(require.main===module)runLocalSite(journey).catch(e=>{console.error(e);process.exitCode=1;});
