const fs = require('fs'), vm = require('vm'), assert = require('node:assert/strict');
const worker = fs.readFileSync('worker/index.js', 'utf8');
const s = worker.indexOf('// === ATTRIBUTION_SOURCE_START ===');
const e = worker.indexOf('// === ATTRIBUTION_SOURCE_END ===');
assert.ok(s > 0 && e > s, '归因纯函数块未找到');
const src = worker.slice(s, e);
const ctx = vm.createContext({ Math, JSON, Map, Set, String });
vm.runInContext(src + '\nglobalThis.__api = { attributionKey, aggregateAttribution, ATTR_UNATTRIBUTED };', ctx);
const { attributionKey, aggregateAttribution, ATTR_UNATTRIBUTED } = ctx.__api;

const H = (o) => ({ lines_snapshot: '[]', ...o });

(async () => {
  // ① 收件人规范化：大小写/空格差异归一为同一 key
  const k1 = attributionKey('  Marv  VA ', 'US', '92548');
  const k2 = attributionKey('marv va', 'us', '92548');
  assert.equal(k1, k2, '大小写与连续空格应归一');
  assert.match(k1, /^ck_/, '应为规范化哈希');
  // ② 不同地址不同 key；空收件人不猜测
  assert.notEqual(attributionKey('marv va', 'US', '92548'), attributionKey('marv va', 'US', '90001'));
  assert.equal(attributionKey('', 'US', '92548'), '', '空收件人返回空串');
  // ③ 按 channel 聚合 + 利润直接读账本
  const headers = [
    H({ order_no: 'A1', channel: 'instagram', channel_campaign: 'summer24', end_client_key: 'kc', lines_snapshot: '[{"sku":"S1"}]' }),
    H({ order_no: 'A2', channel: 'instagram', channel_campaign: 'summer24', end_client_key: 'kc', lines_snapshot: '[{"sku":"S1"}]' }),
    H({ order_no: 'B1', channel: 'tiktok', end_client_key: 'kt', lines_snapshot: '[{"sku":"S2"}]' }),
    H({ order_no: 'C1', lines_snapshot: '[{"sku":"S1"}]' }),
  ];
  const records = [
    { order_no: 'A1', receivable_cents: 10000, profit_cents: 3000, eligible: 1 },
    { order_no: 'A2', receivable_cents: 5000, profit_cents: 1500, eligible: 1 },
    { order_no: 'B1', receivable_cents: 8000, profit_cents: 2000, eligible: 1 },
    { order_no: 'C1', receivable_cents: 4000, profit_cents: 9999, eligible: 0 },
  ];
  const r = aggregateAttribution(headers, records, null);
  const ig = r.buckets.find(b => b.channel === 'instagram');
  assert.equal(ig.orders, 2);
  assert.equal(ig.profitCents, 4500, '利润=两单之和');
  assert.equal(ig.receivableCents, 15000);
  assert.equal(ig.campaigns.length, 1, '活动数');
  assert.equal(ig.campaigns[0].name, 'summer24');
  assert.equal(ig.campaigns[0].count, 2);
  const un = r.buckets.find(b => b.channel === ATTR_UNATTRIBUTED);
  assert.equal(un.orders, 1, '无归因订单归入未归属');
  assert.equal(un.profitCents, 0, 'eligible=0 的订单不计利润');
  // ④ 复购率：kc 两单算复购，kt/C1 各一单
  assert.equal(r.repeatClients, 1);
  assert.equal(r.identifiedClients, 2);
  assert.equal(r.repeatRate, 0.5);
  // ⑤ operations 品类过滤：只允许 S1，tiktok(S2) 被排除
  const filtered = aggregateAttribution(headers, records, new Set(['S1']));
  assert.equal(filtered.buckets.some(b => b.channel === 'tiktok'), false, '品类外订单应被过滤');
  assert.equal(filtered.buckets.find(b => b.channel === 'instagram').orders, 2);
  const dated = headers.map((h,i)=>({...h,order_date:i<2?'2026-11-30':'2026-12-01',distributor:i===1?'Beta':'Alpha'}));
  const scoped = aggregateAttribution(dated,records,null,{from:'2026-11-01',to:'2026-11-30',distributor:'Beta',categorySkus:new Set(['S1'])});
  assert.deepEqual(Array.from(scoped.buckets[0].orderNos),['A2']);
  assert.deepEqual([scoped.buckets[0].receivableCents,scoped.buckets[0].profitCents,scoped.repeatClients],[5000,1500,0]);
  assert.equal(aggregateAttribution(dated,records,null,{categorySkus:new Set(['UNKNOWN'])}).buckets.length,0);
  const missingItems = H({order_no:'LEGACY',distributor:'Alpha'});
  assert.equal(aggregateAttribution([...dated,missingItems],records,new Set(['S1']),{distributor:'Alpha'}).buckets.some(b=>b.orderNos.includes('LEGACY')),false);

  console.log('PASS attribution normalization, aggregation, repeat rate and SKU scoping');
})().catch(e => { console.error(e); process.exitCode = 1; });
