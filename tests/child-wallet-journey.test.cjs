const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {setup}=require('./channel-prepaid-journey.test.cjs');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

async function journey(origin,password){
  const {admin,ops,a,b,finance,parentId,child,post,draft,review,vendors}=await setup(origin,password);
  const bank=(reference,amount)=>({reference,amount,voucher:'TEST-'+reference});
  const request=referenceNo=>({requestId:randomUUID(),retailMethod:'balance',order:{...draft,referenceNo}});
  const submit=(cmd,status)=>b('orders/actions/create',cmd,status);
  const act=(user,no,action,fields,status)=>user('orders/'+no+'/actions/'+action,fields,status);
  async function balances(bAvailable,aAvailable,frozen){
    for(const user of [a,b,finance]){
      const data=await user('channels'),w=data.childWallets.find(w=>w.childId===child.id);
      assert.equal(w.available,bAvailable);
      assert.equal(w.available,w.added+w.returned-w.spent);
      if(user===b)assert.deepEqual(data.wallets,[]);
      else assert.deepEqual([data.wallets[0].available,data.wallets[0].frozen],[aAvailable,frozen]);
    }
  }
  const deposit={action:'child_topup',requestId:randomUUID(),childId:child.id,...bank('BAL-50',50)};
  for(const user of [b,finance,ops])await user('channels',deposit,403);
  await Promise.all([a('channels',deposit),a('channels',deposit)]);
  await post(a,'child_topup',{childId:child.id,...bank('bal-50',50)},409);
  await post(finance,'topup',{parentId,...bank('BAL-50',50)},409);
  await submit(request('一级不足'),409);
  await balances(5000,0,0);
  await post(finance,'topup',{parentId,...bank('PLATFORM-66',66)});
  const batch=['批量1','批量2'].flatMap(importGroup=>draft.items.map(i=>({...draft,...i,importGroup,referenceNo:importGroup})));
  await b('orders/actions/import',{lines:batch,retailMethod:'balance',requestId:randomUUID()},409);
  assert.equal((await b('channels')).walletSales.length,0);
  await balances(5000,6600,0);
  const commands=[request('余额单1'),request('余额单2')];
  const results=await Promise.allSettled(commands.map(cmd=>submit(cmd)));
  const i=results.findIndex(r=>r.status==='fulfilled');
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const [first]=results[i].value.orderNos;
  assert.deepEqual((await submit(commands[i])).orderNos,[first]);
  await submit({...commands[i],retailMethod:'direct'},409);
  await balances(1100,3300,3300);
  await act(ops,first,'review_order',{approved:false,note:'驳回余额单'});
  await balances(5000,6600,0);
  await act(b,first,'update_rejected',draft);
  await balances(1100,3300,3300);
  await act(ops,first,'review_order',review);
  await act(b,first,'request_cancel',{reason:'发货前取消'});
  await act(ops,first,'decide_cancel',{approved:true});
  await act(ops,first,'decide_cancel',{approved:true},409);
  await balances(5000,6600,0);
  const [second]=(await b('orders/actions/import',{retailMethod:'balance',requestId:randomUUID(),lines:batch.slice(0,draft.items.length)})).orderNos;
  await act(ops,second,'review_order',review);
  for(const v of vendors){
    const task=(await v.api('supplier-tasks')).tasks.find(t=>t.order_no===second);
    await v.api('supplier-tasks/'+task.id+'/action',{action:'ship',version:task.version,carrier:'UPS',trackingNo:'CHILD-'+v.sku});
  }
  await act(ops,second,'delivery',{});
  const application={orderNo:second,kind:'goods',sku:'CH-A',qty:1,reason:'退一件',expectedLastRefund:''};
  await post(b,'refund',application);
  const refund=(await b('channels')).refunds.at(-1);
  await post(ops,'approve_refund',{id:refund.id});
  await post(ops,'approve_refund',{id:refund.id},409);
  await post(b,'refund',application,409); // Another tab still shows the original refundable quantity.
  const {expectedLastRefund,...legacyApplication}=application;
  await post(b,'refund',legacyApplication,409);
  await post(a,'parent_refund',{id:refund.id,...bank('DOUBLE',12)},409);
  await balances(2300,4300,0);
  const bView=await b('channels'),book=bView.childWallets[0];
  assert.deepEqual(book.entries.map(e=>e.balance),[5000,1100,5000,1100,5000,1100,2300]);
  for(const e of book.entries.filter(e=>e.kind==='repay')){
    const origin=book.entries.find(r=>r.id===e.sourceId);
    assert.equal(origin.kind,'receipt');assert.equal(origin.orderNo,e.orderNo);
  }
  const sale=(await a('channels')).walletSales.find(s=>s.orderNo===second);
  assert.deepEqual([sale.charged,sale.credits,sale.received,sale.refunded,sale.outstanding,sale.net],[3300,1000,3900,1200,0,400]);
  const {customer:sibling}=await admin('customers',{account:'wallet.sibling',name:'其他二级',password});
  await post(a,'propose',{account:sibling.account});
  const req=(await ops('channels')).requests.at(-1);
  await post(ops,'approve_link',{id:req.id});await post(admin,'activate',{id:req.id});
  const siblingApi=await signIn(origin,sibling.account,password);
  const siblingView=await siblingApi('channels');
  assert.deepEqual(siblingView.childWallets.map(w=>[w.childId,w.entries]),[[sibling.id,[]]]);
  assert(!JSON.stringify(siblingView).includes('BAL-50'));
  const amountOnly={action:'child_topup',requestId:randomUUID(),childId:sibling.id,amount:'1.25'};
  await Promise.all([a('channels',amountOnly),a('channels',amountOnly)]);
  await a('channels',{...amountOnly,amount:'2.50'},409);
  await a('channels',{...amountOnly,requestId:randomUUID()});
  for(const user of [a,siblingApi,finance]){
    const w=(await user('channels')).childWallets.find(w=>w.childId===sibling.id);
    assert.deepEqual([w.available,w.added,w.spent,w.returned],[250,250,0,0]);
    assert.deepEqual(w.entries.map(e=>e.balance),[125,250]);
    for(const e of w.entries){assert.equal(e.reference,'BW-'+e.id);assert.equal(e.voucher,undefined);}
    assert.notEqual(w.entries[0].reference,w.entries[1].reference);
  }
  await balances(2300,4300,0);
  await post(finance,'topup',{parentId,amount:1},422);
  const {customer:other}=await admin('customers',{account:'wallet.other',name:'其他一级',password});
  await post(ops,'enable_portal',{parentId:other.id});
  const otherApi=await signIn(origin,other.account,password);
  await post(otherApi,'child_topup',{childId:child.id,...bank('OTHER',50)},403);
  assert.deepEqual((await otherApi('channels')).childWallets,[]);
}
runLocalSite(journey).catch(e=>{console.error(e);process.exitCode=1;});
