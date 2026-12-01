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
    const catalogChange=change('categories',before.categories,[...before.categories,name]);
    const operatorChanges=[
      change('assignedCategories',before.assignedCategories,[...before.assignedCategories,name]),
      change('systemUsers',[staff],[{...staff,categories:[...(staff.categories||[]),name]}],staff.id || staff.username)
    ];
    const oldGrant=change('customers',[customer],[{...customer,visibleCategories:[...(customer.visibleCategories||[]),name]}],customer.id);
    const legacy={changes:[catalogChange,...operatorChanges,oldGrant],
      auditLogs:[{action:'新增并授权品类',orderNo:name,detail:'旧开户流程'}]};
    await admin('state/changes',legacy,409);
    await admin('state/changes',{changes:[catalogChange,...operatorChanges],auditLogs:[]},422);
    assert.deepEqual((await admin('state')).state.categories,before.categories);
    const log={action:'新增品类',orderNo:name,detail:'新建测试目录'};
    const patch={changes:[catalogChange],auditLogs:[log]};
    const defaults={...customer,defaultPayment:customer.defaultPayment||'PayPal',
      defaultShipping:customer.defaultShipping||'Company Direct',riskNote:customer.riskNote||'—'};
    await admin('state/changes',{...patch,changes:[...patch.changes,change('customers',[customer],[defaults],customer.id)]});
    const saved=(await admin('state')).state;
    assert(saved.categories.includes(name));
    assert.deepEqual(saved.assignedCategories,before.assignedCategories);
    assert.deepEqual(saved.systemUsers,before.systemUsers);
    assert.deepEqual(saved.customers,before.customers);
    const audits=saved.auditLogs.filter(l=>l.action===log.action && l.orderNo===name);
    assert.equal(audits.length,1);
    assert.equal(audits[0].user,'admin');
    assert(audits[0].time);
    await admin('state/changes',patch,409);
    await admin('state/changes',{changes:[change('categories',saved.categories,[...saved.categories,name])],auditLogs:[log]},422);
    await admin('state/changes',{changes:[change('customers',[customer],[{...customer,codLimit:123456}],customer.id)],auditLogs:[log]},422);
    await admin('state/changes',{changes:[oldGrant],auditLogs:[log]},422);
    await admin('state/changes',{changes:[oldGrant],auditLogs:[]},403);
    const opsLog={action:'修改运营品类权限',orderNo:staff.username,detail:'明确授予新类'};
    await admin('state/changes',{changes:[change('assignedCategories',saved.assignedCategories,[...saved.assignedCategories,'未建品类'])],
      auditLogs:[opsLog]},422);
    await admin('state/changes',{changes:operatorChanges,auditLogs:[opsLog]});
    const allowed=(await admin('state')).state;
    assert(allowed.assignedCategories.includes(name));
    assert(allowed.systemUsers.find(u=>u.username===staff.username).categories.includes(name));
    assert.deepEqual(allowed.customers,before.customers);
    await admin('customers/'+customer.id+'/purchase-scope',{visibleCategories:[name],supplierScope:[],
      expected:{visibleCategories:customer.visibleCategories||[],supplierScope:customer.supplierScope||[]}});
    assert.deepEqual((await admin('state')).state.customers.find(c=>c.id===customer.id).visibleCategories,[name]);
    assert.deepEqual(history(),beforeOrders,'品类与授权不可写回历史订单或改变其版本');
    const buyer=await signIn(origin,'distributor',password);
    await buyer('state/changes',patch,403);
    const incomplete=await buyer('orders/actions/create',{order:{date:'2026-11-30',cod:false,items:[{sku:'R9-DEMO',qty:1}]}},422);
    assert.match(incomplete.error,/收件人/);
    const current=(await admin('state')).state;
    const line=current.orders.find(o=>o.orderNo==='R9-S1');
    const invalid=await admin('state/changes',{changes:[change('orders',[line],[{...line,city:'已编辑'}],line.orderNo)],
      auditLogs:[{action:'新增品类',orderNo:name,detail:'不能绕过订单校验'}]},422);
    assert(invalid.errors.some(e=>e.includes('R9-S1') && e.includes('缺少必要信息')));
    assert.deepEqual(history(),beforeOrders);
  } finally { db.close(); }
}
runLocalSite(run).then(()=>console.log('PASS historical orders survive category creation, permission changes and retries'))
  .catch(error=>{console.error(error);process.exitCode=1;});
