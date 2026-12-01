const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const nodes = {
  'supplier-content': {innerHTML: '', querySelector: () => null},
  'action-drawer': {classList: {add() {}}},
  'drawer-content': {},
  'unified-history': {addEventListener() {}},
  'unified-history-content': {},
};
const c = vm.createContext({
  document: {addEventListener() {}}, window: {addEventListener() {}},
  currentRole: 'supplier', currentPage: 0, sessionUser: {username: 'self', supplierId: 'S', supplierType: 'self_operated'},
  esc: s => String(s ?? ''), money: n => n.toFixed(2), status: String,
  byId: id => nodes[id], toast: message => assert.fail(message),
  showDrawer: (_, title, body) => { c.drawerTitle = title; c.drawer = body; },
  orderRecipientSection: () => '', fulfillmentCarrierOptions: () => '<option>UPS</option>',
});
const run = code => vm.runInContext(code, c);
for (const file of ['src/suppliers.js', 'src/supplier-settlements.js']) run(fs.readFileSync(file, 'utf8'));
const task = {id: 'CURRENT', order_no: 'OWN-001', status: '待接单', created_at: '2026-11-28',
  payload: {items: [{sku: 'SKU', qty: '3'}]}};
const legacy = {...task, id: 'OLD', order_no: 'OWN-OLD', payload: {items: []}};
const pending = {taskCount: 1, taskIds: ['CURRENT'], itemCount: 3};
const zero = {taskCount: 0, taskIds: [], itemCount: 0};
const shipping = {today: '2026-11-28', month: '2026-11', pending, shippedToday: zero, shippedMonth: zero,
  exceptions: zero, inTransit: zero, deliveredMonth: zero, undatedShipped: zero};
const report = {inventoryMode: 'platform', month: '2026-11', stockRows: [], stockTotals: [], profitTotals: [], profitRows: [], shortageRows: []};
const cash = {available: [], excluded: [], batches: [], payments: []};
let financialFailure = true, shippingFailure = false;
c.supplierRequest = async path => {
  if (path.endsWith('/events')) return {events: []};
  if (path === 'supplier-tasks') {
    if (shippingFailure) throw Error('Shipping unavailable');
    return {tasks: [task, legacy], shipping};
  }
  if (financialFailure) throw Error('Finance unavailable');
  if (path === 'suppliers/finance') return {records: []};
  if (path === 'suppliers/performance') return report;
  throw Error(path);
};
c.cash = cash;
c.loadSettlementCenter = async () => {
  if (financialFailure) throw Error('Settlement unavailable');
  return run('settlementData=cash');
};
const overview = () => nodes['supplier-content'].innerHTML;
const hasCard = key => overview().includes('data-supplier-metric="' + key + '"');

(async () => {
  await c.loadSupplierWorkspace();
  assert(hasCard('shipping'));
  assert.match(overview(), /1 单<\/strong><small>3 件商品/);
  assert.match(overview(), /结算数据 · 读取失败/);
  assert(!hasCard('receivable') && !hasCard('inventory'));
  c.openSupplierMetric('shipping');
  assert.match(c.drawer, /CURRENT">上传物流/);
  assert.match(c.drawer, /SKU × 3/);
  assert.doesNotMatch(c.drawer, /OWN-OLD/);
  await c.openSupplierOrderPanel('CURRENT');
  assert.equal(c.drawerTitle, 'OWN-001');
  assert.match(c.drawer, /data-unified-submit="ship"/);
  assert.match(c.drawer, /货款资料读取失败/);
  assert.doesNotMatch(c.drawer, /data-unified-submit="difference"/);
  await c.loadSupplierPanelHistory();
  assert.equal(nodes['unified-history-content'].innerHTML, '0 条操作记录');

  financialFailure = false;
  await c.loadSupplierWorkspace();
  for (const key of ['inventory', 'margin', 'shortage', 'receivable']) assert(hasCard(key), key);
  assert.match(overview(), /在库 0 件 · 0 个 SKU/);
  assert.match(overview(), /USD 0.00/);
  assert.match(overview(), /数量待核对/);
  assert.doesNotMatch(overview(), /0 款 · 共 0 件|读取失败/);
  assert.match(c.supplierPanelGoods(legacy, null), /— 件 · 数量待核对/);
  assert.equal(c.supplierStockSummary([{onHand: 3}, {onHand: 0}, {onHand: 5}]), '在库 8 件 · 2 个 SKU');

  shipping.pending = {taskCount: 1, taskIds: ['OLD'], itemCount: null};
  await c.loadSupplierWorkspace();
  c.openSupplierMetric('shipping');
  assert.match(c.drawer, /1 单 · — 件 · 数量待核对/);
  assert.match(c.drawer, /OWN-OLD/);
  assert.doesNotMatch(c.drawer, /OWN-001|null 件|0 件/);

  // Failed refresh preserves the last good snapshot and identifies it; a new session has no count until a read succeeds.
  shippingFailure = true;
  await c.loadSupplierWorkspace();
  assert(hasCard('shipping'));
  assert.match(overview(), /发货概览 · 更新失败，显示上次数据/);
  c.sessionUser = {...c.sessionUser, username: 'second'};
  await c.loadSupplierWorkspace();
  assert(!hasCard('shipping'));
  assert(hasCard('inventory'));
  assert.match(overview(), /发货概览<\/h3><p>读取失败/);
  shippingFailure = false;
  await c.loadSupplierWorkspace();
  assert(hasCard('shipping'));
  assert.doesNotMatch(overview(), /读取失败|更新失败/);
  console.log('PASS supplier shipping survives financial outages, recovers independently, preserves uncertain quantities and avoids reporting false zeros.');
})().catch(error => {console.error(error); process.exitCode = 1;});
