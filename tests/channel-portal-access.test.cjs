const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

async function journey(origin,password,root){
  const [admin,ops,a,finance]=await Promise.all(['admin','operations','distributor','finance'].map(name=>signIn(origin,name,password)));
  const post=(api,action,fields,status)=>api('channels',{action,requestId:randomUUID(),...fields},status);
  const parentId=(await a('session')).user.distributorId;
  const {customer:other}=await ops('customers',{account:'portal.other',name:'另一位一级',password});
  const otherA=await signIn(origin,other.account,password);
  const before=(await a('state')).state.customers[0];
  const grant={action:'enable_portal',parentId,requestId:randomUUID()};
  await Promise.all([ops('channels',grant),ops('channels',grant)]);
  await post(admin,'enable_portal',{parentId:other.id});
  assert.deepEqual((await a('state')).state.customers[0],before);
  const topup={amount:33,reference:'PORTAL-DEP-33',voucher:'test',parentId};
  await post(a,'topup',topup,403);
  await post(finance,'topup',topup);
  assert.deepEqual((await a('channels')).wallets.map(w=>[w.available,w.frozen]),[[3300,0]]);
  assert.deepEqual((await otherA('channels')).wallets.map(w=>[w.parentId,w.balance]),[[other.id,0]]);
  assert.deepEqual((await otherA('channels')).walletEntries,[]);
  await post(a,'propose',{account:other.account},409);
  const {customer:child}=await admin('customers',{account:'portal.child',name:'门户二级',password});
  await post(a,'propose',{account:child.account});
  await post(ops,'enable_portal',{parentId:child.id},409);
  const request=(await ops('channels')).requests.find(r=>r.account===child.account);
  await post(ops,'approve_link',{id:request.id});
  await post(admin,'activate',{id:request.id});
  // Recreate the prior release's representation in this isolated database.
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try{
    db.prepare("UPDATE app_state SET payload=json_remove(payload,'$.channelProgram.portalGrants'),version=version+1 WHERE id=1").run();
  }finally{db.close();}
  assert.equal((await a('state')).state.channelPortalEnabled,true);
  const inherited=(await admin('channels')).portalAccounts.find(c=>c.id===parentId);
  assert(inherited.enabled && inherited.existingLink && inherited.by==='admin');
  assert.equal((await a('channels')).wallets[0].available,3300);
  await otherA('channels',undefined,403);
}
runLocalSite(journey).catch(error=>{console.error(error);process.exitCode=1;});
