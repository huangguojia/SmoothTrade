const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

async function test(origin,password,root){
  const [a,ops,admin,finance]=await Promise.all(['distributor','operations','admin','finance'].map(name=>signIn(origin,name,password)));
  const parentId=(await a('session')).user.distributorId;
  const initial='Test!9a'+randomUUID();
  const create=(fields={})=>({action:'create_child',requestId:randomUUID(),account:'Buyer+1@Example.test',name:'新下级',password:initial,...fields});
  const grant={action:'enable_portal',parentId,requestId:randomUUID()};
  const request=create({amount:'16.25',reference:'TEST-OPEN-16',voucher:'TEST-VOUCHER'});
  await a('channels',request,403);await ops('channels',grant);
  await ops('channels',request,403);await finance('channels',request,403);
  for(const fields of [{account:'invalid'},{amount:'-1'},{amount:'0.001'},{amount:5},{amount:2,reference:'TEST-REF'},{password:'short'}]){
    await a('channels',create(fields),422);
  }
  assert.equal((await a('channels')).links.length,0);
  const both=await Promise.all([a('channels',request),a('channels',request)]);
  assert.deepEqual(both,[{ok:true},{ok:true}]);
  const b=await signIn(origin,'buyer+1@example.test',initial);
  const {state}=await b('state');
  assert.equal(state.channelTier,2);assert.equal(state.channelPortalEnabled,false);
  assert.deepEqual(state.customers[0].visibleCategories,[]);assert.equal(state.skus.length,0);
  await b('channels',create({account:'grandchild@example.test'}),403);
  await a('channels',{...request,name:'另一位'},409);
  await a('channels',create({account:'BUYER+1@EXAMPLE.TEST'}),409);
  await a('channels',create({account:'other@example.test'}),409);
  await a('channels',create({name:'流水重复',account:'other@example.test',amount:1,reference:'test-open-16',voucher:'other'}),409);
  for(const api of [a,b,finance]){
    const d=await api('channels'),w=d.childWallets[0];
    assert.deepEqual([w.available,w.added,w.entries.length,w.entries[0].reference,w.entries[0].voucher],[1625,1625,1,'TEST-OPEN-16','TEST-VOUCHER']);
    if(api!==b)assert.equal(d.wallets[0].available,0);
    assert(!JSON.stringify(d).includes(initial));
  }
  assert.equal((await a('channels')).links.length,1);
  const blank=create({name:'',account:'second@example.test',amount:'0'});await a('channels',blank);
  const fresh=await signIn(origin,blank.account,initial),wallet=(await fresh('channels')).childWallets[0];
  assert.deepEqual([wallet.name,wallet.available,wallet.entries.length],[blank.account,0,0]);
  const race=()=>a('channels',create({name:'',account:'race@example.test'}));
  const collision=await Promise.allSettled([race(),race()]);
  assert.equal(collision.filter(r=>r.status==='fulfilled').length,1);
  assert.match(collision.find(r=>r.status==='rejected').reason.message,/409/);
  const db=new DatabaseSync(join(root,'db','profitflow.db'),{readOnly:true});
  try{
    const payload=db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload;
    assert(!payload.includes(initial));assert(!JSON.stringify(db.prepare('SELECT * FROM audit_events').all()).includes(initial));
    assert(!JSON.parse(payload).customers.some(c=>c.account==='other@example.test'));
  }finally{db.close();}
  assert((await admin('channels')).links.some(l=>l.account===blank.account));
}
runLocalSite(test).catch(error=>{console.error(error);process.exitCode=1;});
