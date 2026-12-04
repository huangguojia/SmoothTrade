const {signIn,setupCategoryAccess,grantCustomerCategories}=require('./local-site.cjs');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');

// Reconstruct real pre-cutover orders in an isolated database; the order dates and API body do not control the policy.
function setChannelCutover(root,active) {
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try{db.prepare('UPDATE channel_prepaid_cutover SET starts_at=? WHERE id=1').run(active?0:4102444800);}finally{db.close();}
}

// Seed account and catalog master data only. The caller drives every channel/order transaction.
async function channelSite(origin,password,admin,ops,platformStock=false){
  const categories=['国内货盘','外部货盘'];
  const {state}=await admin('state'),parent=state.customers[0],parentId=parent.id;
  await setupCategoryAccess(admin,state,categories,parent);
  const vendors=[];
  for(const [i,category] of categories.entries()){
    const sku=['CH-A','CH-B'][i],username='sup.channel.'+i,unit=8-i;
    const {id}=await admin('suppliers',{name:category,username,password,inventoryMode:i===0 && platformStock?'platform':'external',categories:[category]});
    const api=await signIn(origin,username,password);
    const r=await api('suppliers/sku-requests',{kind:'create',sku,name:sku,category,currency:'USD',supplyPrice:unit,originPrices:{'国内发货':{unitPrice:unit,currency:'USD',version:0}}});
    await ops('suppliers/sku-requests/'+r.id+'/review',{decision:'approve',customerPrice:10});
    await admin('suppliers/shipping-rates',{supplierId:id,origin:'国内发货',shipping:0,currency:'USD',version:0});
    vendors.push({id,sku,api,unit,username});
  }
  const {customer:child}=await admin('customers',{account:'channel.child',name:'二级甲',password,contact:'乙'});
  await grantCustomerCategories(admin,child,categories);
  return {categories,parent,parentId,vendors,child};
}
module.exports={channelSite,setChannelCutover};
