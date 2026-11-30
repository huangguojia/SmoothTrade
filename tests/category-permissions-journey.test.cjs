const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {join} = require('node:path');
const {runLocalSite, signIn} = require('./helpers/local-site.cjs');
const {seedCases} = require('./statement-reversal-journey.test.cjs');

async function run(origin, password, root) {
  const admin = await signIn(origin, 'admin', password);
  const db = new DatabaseSync(join(root, 'db', 'profitflow.db'));
  try {
    const raw = () => JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    seedCases(db, raw());
    const history = () => db.prepare('SELECT order_no,version,lines_snapshot FROM order_headers ORDER BY order_no').all();
    const beforeOrders = history();
    const before = (await admin('state')).state;
    const name = '手作工具';
    const customer = before.customers[0];
    const staff = before.systemUsers.find(u => u.role === '运营');
    const change = (field, old, after, key) => ({field, before:old, after, ...(key ? {key} : {})});
    const patch = {changes:[
      change('categories', before.categories, [...before.categories,name]),
      change('assignedCategories', before.assignedCategories, [...before.assignedCategories,name]),
      change('systemUsers', [staff], [{...staff,categories:[...(staff.categories || []),name]}], staff.id || staff.username),
      change('customers', [customer], [{...customer,visibleCategories:[...(customer.visibleCategories || []),name]}], customer.id),
    ], auditLogs:[{action:'新增并授权品类',orderNo:name,detail:'上新授权'}]};
    await admin('state/changes',patch);
    const saved=(await admin('state')).state;
    assert(saved.categories.includes(name));
    assert(saved.assignedCategories.includes(name));
    assert(saved.systemUsers.find(u=>u.username===staff.username).categories.includes(name));
    const granted=saved.customers.find(c=>c.id===customer.id);
    assert(granted.visibleCategories.includes(name));
    assert.equal(saved.auditLogs.filter(l=>l.action==='新增并授权品类' && l.orderNo===name).length,1);
    const audit=saved.auditLogs.find(l=>l.action==='新增并授权品类');
    assert.equal(audit.user,'admin');
    assert(audit.time);
    await admin('state/changes',patch,409);
    await admin('state/changes',{changes:[change('categories',saved.categories,[...saved.categories,name])],
      auditLogs:patch.auditLogs},422);
    await admin('state/changes',{changes:[change('customers',[granted],[{...granted,codLimit:123456,visibleCategories:[]}],customer.id)],
      auditLogs:patch.auditLogs},422);
    await admin('state/changes',{changes:[change('assignedCategories',saved.assignedCategories,[...saved.assignedCategories,'未建品类'])],
      auditLogs:patch.auditLogs},422);
    await admin('state/changes',{changes:[change('customers',[granted],[{...granted,visibleCategories:[]}],customer.id)],
      auditLogs:[{action:'修改分销商品类权限',orderNo:customer.name,detail:'移除 '+name}]});
    assert(!(await admin('state')).state.customers.find(c=>c.id===customer.id).visibleCategories.includes(name));
    assert.deepEqual(history(),beforeOrders,'品类与授权不可写回历史订单或改变其版本');
    const buyer=await signIn(origin,'distributor',password);
    await buyer('state/changes',patch,403);
    const incomplete=await buyer('orders/actions/create',{order:{date:'2026-11-30',cod:false,items:[{sku:'R9-DEMO',qty:1}]}},422);
    assert.match(incomplete.error,/收件人/);
    const current=(await admin('state')).state;
    const line=current.orders.find(o=>o.orderNo==='R9-S1');
    const invalid=await admin('state/changes',{changes:[change('orders',[line],[{...line,city:'已编辑'}],line.orderNo)],
      auditLogs:[{action:'新增并授权品类',orderNo:name,detail:'不能绕过订单校验'}]},422);
    assert(invalid.errors.some(e=>e.includes('R9-S1') && e.includes('缺少必要信息')));
    assert.deepEqual(history(),beforeOrders);
  } finally { db.close(); }
}
runLocalSite(run).then(()=>console.log('PASS historical orders survive category creation, permission changes and retries'))
  .catch(error=>{console.error(error);process.exitCode=1;});
