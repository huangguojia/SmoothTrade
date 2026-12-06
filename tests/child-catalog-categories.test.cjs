const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {runLocalSite,signIn,grantCustomerCategories}=require('./helpers/local-site.cjs');
const {channelSite}=require('./helpers/channel-site.cjs');

runLocalSite(async(origin,password)=>{
  const [admin,ops,a]=await Promise.all(['admin','operations','distributor'].map(account=>signIn(origin,account,password)));
  const {categories,parent,parentId,vendors}=await channelSite(origin,password,admin,ops);
  const [category]=categories;
  const channel=(api,action,fields)=>api('channels',{action,requestId:randomUUID(),...fields});
  await channel(admin,'enable_portal',{parentId});
  const account='catalog.b@example.com';
  await channel(a,'create_child',{account,name:'测试二级',password});
  const b=await signIn(origin,account,password),childId=(await b('session')).user.distributorId;
  async function grant(id,visible,supplierIds){
    const customer=(await admin('state')).state.customers.find(c=>c.id===id);
    return grantCustomerCategories(admin,customer,visible,supplierIds?[{category,supplierIds}]:[]);
  }
  async function catalog(status,purchasableCount=0,pendingPriceCount=0,skus=[]){
    const {state}=await b('state');
    const expected=status?[{category,status,purchasableCount,pendingPriceCount}]:[];
    assert.deepEqual(state.channelCatalogCategories,expected);
    assert.deepEqual(state.categories,status?[category]:[]);
    assert.deepEqual(state.customers.map(c=>c.id),[childId]);
    assert.deepEqual(state.skus.map(p=>p.sku),skus);
    for(const p of state.skus)for(const key of ['base','channel1','supplierId'])assert(!Object.hasOwn(p,key));
  }
  const options=id=>admin('customers/purchase-options?customerId='+id);
  assert.equal((await options(childId)).channelParentName,parent.name);
  assert.equal((await options(parentId)).channelParentName,null);
  await b('customers/purchase-options?customerId='+childId,undefined,403);
  assert.equal((await a('state')).state.channelCatalogCategories,undefined);
  await b('state/changes',{changes:[{field:'channelCatalogCategories',before:[],after:[]}],auditLogs:[]},403);
  await catalog(null);
  await grant(parentId,[]);
  await grant(childId,[category]);
  await catalog('parent_scope');
  await grant(parentId,categories);
  await catalog('pending_price',0,1);
  const order={date:'2026-12-06',cod:false,recipientName:'测试',address1:'1 Test Rd',city:'City',state:'CA',postalCode:'90001',country:'US',items:[{sku:'CH-A',qty:1}]};
  const unpriced=await b('orders/actions/create',{order,requestId:randomUUID()},422);
  assert.match(unpriced.error,/报价/);

  const {id:other}=await admin('suppliers',{name:'同品类供货方',username:'sup.other',password,categories:[category]});
  await grant(childId,[category],[other]);
  await catalog('no_supply');
  const otherSupplier=await signIn(origin,'sup.other',password);
  const request=await otherSupplier('suppliers/sku-requests',{kind:'create',sku:'CAT-OTHER',name:'另一供货方商品',category,currency:'USD',supplyPrice:8});
  await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:11});
  await grant(parentId,categories,[vendors[0].id]);
  await catalog('parent_scope');
  await grant(parentId,categories);
  await catalog('pending_price',0,1);
  await grant(childId,[category]);
  await catalog('pending_price',0,2);
  await channel(a,'price',{childId,scope:'sku',key:'CH-A',currency:'USD',add:0});
  await catalog('available',1,1,['CH-A']);
  await grant(parentId,categories,[other]);
  await catalog('pending_price',0,1);
  await grant(childId,[category],[vendors[0].id]);
  await catalog('parent_scope');
  await admin('customers/'+parentId+'/status',{expected:'正常',value:'停用'});
  await catalog('parent_inactive');
  await grant(childId,[]);
  await catalog(null);
  console.log('PASS child category grants, parent scope, effective owners, pending prices, SKU isolation and revocation');
}).catch(e=>{console.error(e);process.exitCode=1;});
