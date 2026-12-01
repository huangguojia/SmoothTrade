const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {signIn,proof,createWarehouse} = require('./local-site.cjs');

async function setupCodSite(origin,password) {
  const [admin,ops,buyer,finance]=await Promise.all(['admin','operations','distributor','finance'].map(u=>signIn(origin,u,password)));
  const {state}=await admin('state'), customer=state.customers[0], sku='COD-10', categories=['COD'];
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const address={recipientName:'Test',address1:'1 Main St',city:'Test City',state:'CA',postalCode:'90001',country:'US'};
  await admin('state/changes',{changes:[
    {field:'categories',before:state.categories,after:categories},
    {field:'assignedCategories',before:state.assignedCategories,after:categories},
    {field:'customers',key:customer.id,before:[customer],after:[{...customer,visibleCategories:categories}]},
    {field:'collectionMethodConfig',before:state.collectionMethodConfig,after:{PayPal:{rate:5,fixed:1}}},
  ],auditLogs:[]});
  const warehouse=await createWarehouse(origin,admin,password,['COD']);
  const expected=Object.fromEntries(['allowCod','codLimit','codOutstandingLimit','codShortfallCreditLimit','riskLevel','codEffectiveDate','codApprovalReason'].map(k=>[k,customer[k]??null]));
  await admin('customers/'+customer.id+'/cod-settings',{expected,reason:'Credit funding test',settings:{...expected,allowCod:true,codLimit:1000,codOutstandingLimit:2000,codShortfallCreditLimit:30,riskLevel:'正常',codEffectiveDate:date}});
  await ops('skus/import',{rows:[{sku,name:sku,category:'COD',currency:'USD',channel1:4,customerPrice:10,expected:null}]});
  let opening=true;
  async function stock(poNo,qty,itemSku=sku,price=4) {
    if(opening)await admin('suppliers/sku-binding',{sku:itemSku,version:0,supplierId:(await warehouse('session')).user.supplierId});
    await warehouse('state/changes',{changes:[{field:'purchases',key:poNo,before:[],after:[{poNo,sku:itemSku,qty,receivedQty:qty,price,status:'已入库',currency:'USD',date}]}],auditLogs:[]});
    if(opening){await admin('suppliers/sku-binding',{sku:itemSku,version:1,supplierId:''});opening=false;}
  }
  const endpoint=(no,action)=>'orders/'+no+'/actions/'+action;
  const action=(no,name,body={},status)=>ops(endpoint(no,name),body,status);
  const read=async (no,account=buyer)=>(await account('state')).state.orders.find(x=>x.orderNo===no);
  const report=async no=>(await finance('finance/records')).records.find(x=>x.orderNo===no);
  const reconcile=(no,status)=>finance(endpoint(no,'finance_reconcile'),{},status);
  const ship=(no,status)=>action(no,'shipment',{carrier:'UPS',trackingNo:'TEST-'+no},status);
  const available=async()=>(await buyer('state')).state.skus.find(s=>s.sku===sku).availableQty;
  async function create(ref,amount,paid=true,items=[{sku,qty:1}]) {
    const requestId=randomUUID(),body={requestId,order:{...address,date,referenceNo:ref,cod:amount>0,...(amount>0 ? {collectionAmount:amount,collectionMethod:'PayPal'} : {}),items}};
    if(paid)body.payment={amount,method:'PayPal',reference:'PAY-'+ref,proof:await buyer('order-draft-proof',proof(ref,requestId))};
    const no=(await buyer('orders/actions/create',body)).orderNos[0];
    await action(no,'review_order',{approved:true,source:'warehouse',operation:2,logistics:3,confirmPayment:paid,paid:amount});
    return no;
  }
  async function submit(no,amount,ref,extra=false,status) {
    const file=await buyer('orders/'+no+'/payment-proof',proof(ref));
    return buyer(endpoint(no,extra?'submit_supplement':'submit_payment'),{amount,reference:ref,method:extra?'Bank Transfer':'PayPal',proof:file},status);
  }
  async function amounts(no,settled,remaining) {
    const r=await report(no);
    assert.deepEqual([r.settled,r.remaining],[settled,remaining],no);
  }
  return {admin,warehouse,ops,buyer,finance,sku,date,stock,endpoint,action,read,report,reconcile,ship,available,create,submit,amounts};
}
module.exports={setupCodSite};
