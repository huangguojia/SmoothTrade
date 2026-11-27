// 补历史数据缺口（导出截断导致）：
// 1) 代收方式费率配置 collectionMethodConfig —— 由历史订单的 feeRate/fixedFee 反推
// 2) 已发货/已签收订单缺失的承运商与物流单号 —— 优先取 order_events，其次标记 LEGACY- 待补录
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DB = process.argv[2];
const SEED_DIR = process.argv[3];
const DRY = process.argv.includes('--dry');
const db = new DatabaseSync(DB);
const round = (v, d = 4) => Math.round((v + Number.EPSILON) * 10 ** d) / 10 ** d;

const load = (f) => {
  const file = path.join(SEED_DIR, `${f}.jsonl`);
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); Array.isArray(r) ? out.push(...r) : out.push(r); } catch {}
  }
  return out;
};

const state = JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);

// ---------- 1. 代收方式配置 ----------
const methodStats = new Map();
for (const l of load('order_lines')) {
  let p = null; try { p = JSON.parse(l.payload); } catch {}
  const raw = l.payload || '';
  const pick = (k) => p ? p[k] : (raw.match(new RegExp('"' + k + '":"?([^",}]*)')) || [])[1];
  const isCod = p ? p.cod === true : /"cod":true/.test(raw);
  if (!isCod) continue;
  const method = String(pick('collectionMethod') || '').trim();
  if (!method) continue;
  const rate = Number(pick('feeRate') || 0), fixed = Number(pick('fixedFee') || 0);
  const s = methodStats.get(method) || { rate: [], fixed: [], n: 0 };
  s.rate.push(rate); s.fixed.push(fixed); s.n++;
  methodStats.set(method, s);
}
const mode = (arr) => {
  const m = new Map();
  for (const v of arr) m.set(v, (m.get(v) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
};
const config = {};
for (const [method, s] of methodStats) config[method] = { rate: mode(s.rate), fixed: mode(s.fixed) };
state.collectionMethodConfig = { ...(state.collectionMethodConfig || {}), ...config };
console.log(`[代收配置] ${Object.entries(config).map(([k, v]) => `${k} ${v.rate}%+${v.fixed}`).join('；') || '无'}`);

// ---------- 2. 物流单号回填 ----------
const events = load('order_events');
const shipped = new Map();
for (const e of events) {
  if (e.action !== 'shipment' || !e.detail) continue;
  const m = String(e.detail).match(/^(.+?)\s*·\s*(\S+)/);
  if (m) shipped.set(e.order_no, { carrier: m[1].trim(), trackingNo: m[2].trim() });
}
let fromEvents = 0, placeholder = 0;
const setTracking = db.prepare(`UPDATE order_lines SET payload=json_set(payload,'$.trackingNo',?,'$.carrier',COALESCE(json_extract(payload,'$.carrier'),?)) WHERE order_no=? AND (json_extract(payload,'$.trackingNo') IS NULL OR json_extract(payload,'$.trackingNo')='')`);
const setPlaceholder = db.prepare(`UPDATE order_lines SET payload=json_set(payload,'$.trackingNo','LEGACY-'||order_no,'$.carrier',COALESCE(json_extract(payload,'$.carrier'),'未知'),'$.shippingNote',COALESCE(json_extract(payload,'$.shippingNote'),'')||'历史数据缺物流单号，待补录') WHERE order_no=? AND (json_extract(payload,'$.trackingNo') IS NULL OR json_extract(payload,'$.trackingNo')='')`);

const shippedOrders = db.prepare(`SELECT DISTINCT order_no FROM order_lines WHERE json_extract(payload,'$.fulfillmentStatus') IN ('已发货','已签收')`).all();
for (const { order_no: orderNo } of shippedOrders) {
  const ev = shipped.get(orderNo);
  if (ev) {
    const r = setTracking.run(ev.trackingNo, ev.carrier, orderNo);
    fromEvents += Number(r.changes || 0);
  } else {
    const r = setPlaceholder.run(orderNo);
    placeholder += Number(r.changes || 0);
  }
}
if (!DRY && (fromEvents || placeholder)) {
  db.prepare(`UPDATE order_headers SET lines_snapshot=(
    SELECT json_group_array(json(payload)) FROM (SELECT payload FROM order_lines WHERE order_no=order_headers.order_no ORDER BY source_index)
  ) WHERE EXISTS(SELECT 1 FROM order_lines WHERE order_no=order_headers.order_no)`).run();
}
console.log(`[物流回填] 事件恢复 ${fromEvents} 行；无源标记待补录 ${placeholder} 行`);

if (!DRY) {
  // 关键：app_state 里绝不能再带 orders —— 否则 normalize_orders 触发器会用旧快照覆盖 order_lines 的修复
  delete state.orders;
  db.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1')
    .run(JSON.stringify(state), new Date().toISOString(), 'system:repair-legacy');
  console.log('[写入] 已更新 app_state（代收配置）与 order_lines（物流单号）');
}
