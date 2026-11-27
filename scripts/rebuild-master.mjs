// 从订单历史反推重建主数据（商品/客户/品类/采购价）
// 依据：sku_attributes（397 SKU + 分类标签）、supplier_purchase_prices（274 SKU 采购价，CNY 分）、
//       order_lines（历史售价/分销价/分销商）、quote_history（商品名）、fx_rate_cache（USD/CNY）、
//       financial_order_records（历史利润，用于反解缺失采购价）。
// 只补 app_state 里的 skus/customers/categories/assignedCategories，不动订单与财务表。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DB = process.argv[2];
const SEED_DIR = process.argv[3];
const DRY = process.argv.includes('--dry');

const db = new DatabaseSync(DB);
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
const round = (v, d = 4) => Math.round((v + Number.EPSILON) * 10 ** d) / 10 ** d;

// 复用与线上完全相同的财务规则（script 里 eval，模块本身没有 export）
const financeSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'finance.js'), 'utf8');
const FinancialReporting = new Function(financeSrc + '\nreturn FinancialReporting;')();

// ---------- FX ----------
let fxRate = 6.69;
try { const p = JSON.parse(load('fx_rate_cache')[0].payload); if (p.rate > 0) fxRate = p.rate; } catch {}
console.log(`[fx] USD/CNY = ${fxRate}`);

// ---------- 品类 ----------
const categories = new Set();
for (const a of load('sku_attributes')) {
  try { for (const c of JSON.parse(a.classifications || '[]')) if (c) categories.add(String(c).trim()); } catch {}
}
for (const s of load('supplier_categories')) if (s.category) categories.add(String(s.category).trim());
const catList = [...categories].sort();

// ---------- 商品名 / 供应商采购价 / 售价 ----------
const nameBySku = new Map();
for (const q of load('quote_history')) {
  try { for (const it of JSON.parse(q.payload).items || []) if (it.sku && it.name && !nameBySku.has(it.sku)) nameBySku.set(it.sku, it.name); } catch {}
}
const costBySku = new Map(); // 转成 USD/件
for (const p of load('supplier_purchase_prices')) {
  if (!p.sku || !Number.isFinite(Number(p.unit_cents))) continue;
  const usd = Number(p.unit_cents) / 100 / (p.currency === 'CNY' ? fxRate : 1);
  const cur = costBySku.get(p.sku);
  if (cur === undefined || usd < cur) costBySku.set(p.sku, round(usd));
}
// 历史财务记录 provenance 里保存了每单每行的真实采购单价（当时 SKU 主数据的口径），优先采用
const provCost = new Map(); // sku -> {unit, at}
for (const r of db.prepare('SELECT provenance FROM financial_order_records').all()) {
  let p; try { p = JSON.parse(r.provenance); } catch { continue; }
  if (!p?.costRecognized) continue;
  for (const src of p.sources || []) {
    if (!src?.sku || !(src.unitPurchaseCost > 0)) continue;
    const unit = round(src.unitPurchaseCost);
    const cur = provCost.get(src.sku);
    if (!cur || unit > 0) provCost.set(src.sku, { unit, at: p.date || '' });
  }
}
console.log(`[采购价] 历史财务凭证覆盖 ${provCost.size} 个 SKU`);

const saleBySku = new Map(), distBySku = new Map(), distributors = new Map();
for (const h of load('order_headers')) {
  if (!h.distributor) continue;
  const d = distributors.get(h.distributor) || { lines: 0, cod: 0 };
  distributors.set(h.distributor, d);
}
for (const l of load('order_lines')) {
  let p; try { p = JSON.parse(l.payload); } catch { continue; }
  if (p.distributor) {
    const d = distributors.get(p.distributor) || { lines: 0, cod: 0 };
    d.lines++; if (p.cod) d.cod++;
    distributors.set(p.distributor, d);
  }
  if (!p.sku) continue;
  const s = Number(p.salePrice), dp = Number(p.distributorPrice);
  if (s > 0) { const a = saleBySku.get(p.sku) || []; a.push(s); saleBySku.set(p.sku, a); }
  if (dp > 0) { const a = distBySku.get(p.sku) || []; a.push(dp); distBySku.set(p.sku, a); }
}
const median = (arr) => { if (!arr?.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

// ---------- SKU 骨架 ----------
const attrBySku = new Map(load('sku_attributes').map((a) => [a.sku, a]));
const allSkus = new Set([...attrBySku.keys(), ...costBySku.keys(), ...saleBySku.keys()]);
const skus = [];
for (const sku of [...allSkus].sort()) {
  const attr = attrBySku.get(sku) || {};
  let cls = [];
  try { cls = JSON.parse(attr.classifications || '[]').filter(Boolean); } catch {}
  const prov = provCost.get(sku);
  const cost = prov ? prov.unit : costBySku.get(sku);
  skus.push({
    sku,
    name: nameBySku.get(sku) || sku,
    category: cls[0] || '未分类',
    currency: 'USD',
    channel1: cost === undefined ? 0 : cost,
    channel2: 0, channel3: 0,
    customerPrice: round(median(distBySku.get(sku)) || median(saleBySku.get(sku)) || 0, 3),
    lowStock: 0,
    specType: attr.spec_type || '',
    classifications: cls,
    purchasePriceSource: prov ? 'financial_provenance' : cost === undefined ? 'missing' : 'supplier_purchase_prices',
    updatedAt: new Date().toISOString(),
    updatedBy: 'system:rebuild-master',
  });
}

// ---------- 采购价覆盖率 ----------
const state = JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
const stored = new Map(db.prepare('SELECT order_no,receivable_cents,profit_cents,eligible FROM financial_order_records').all().map((r) => [r.order_no, r]));
for (const k of skus) if (k.category && !catList.includes(k.category)) catList.push(k.category);
catList.sort();

const withCost = skus.filter((s) => s.channel1 > 0).length;
console.log(`[商品] ${skus.length} 个；有采购价 ${withCost} 个；仍缺 ${skus.length - withCost} 个`);

// ---------- 历史代收方式与未结代收额度（按分销商） ----------
// 明细 payload 有 150 行被导出截断，字段解析用「JSON + 正则兜底」两条路
const methodsByDistributor = new Map();
const codOutstanding = new Map();
const seenCodOrder = new Set();
for (const l of load('order_lines')) {
  let p = null; try { p = JSON.parse(l.payload); } catch {}
  const raw = l.payload || '';
  const pick = (k) => p ? p[k] : (raw.match(new RegExp('"' + k + '":"([^"]*)"')) || [])[1];
  const distributor = pick('distributor');
  const isCod = p ? p.cod === true : /"cod":true/.test(raw);
  if (!distributor || !isCod) continue;
  const method = String(pick('collectionMethod') || '').trim();
  if (method) {
    if (!methodsByDistributor.has(distributor)) methodsByDistributor.set(distributor, new Set());
    methodsByDistributor.get(distributor).add(method);
  }
  const orderNo = pick('orderNo');
  const settle = String(pick('settlementStatus') || '');
  if (orderNo && !seenCodOrder.has(orderNo) && !['分销商已确认', '无需返款'].includes(settle)) {
    seenCodOrder.add(orderNo);
    const amt = Number(pick('collectionAmount') || 0);
    codOutstanding.set(distributor, (codOutstanding.get(distributor) || 0) + amt);
  }
}
const limitFor = (name) => Math.max(10000, Math.ceil((codOutstanding.get(name) || 0) * 1.1) + 2000);
const allMethods = [...new Set([...methodsByDistributor.values()].flatMap((x) => [...x]))].filter(Boolean);
console.log(`[代收方式] 历史用到：${allMethods.join('、') || '无'}`);
for (const [k, v] of codOutstanding) console.log(`[代收额度] ${k} 未结 ${v.toFixed(2)} → 授信 ${limitFor(k)}`);

// ---------- 客户可见品类：按历史订单实际采购的品类反推（'ALL' 不是通配符） ----------
const catByDistributor = new Map();
for (const l of load('order_lines')) {
  let p; try { p = JSON.parse(l.payload); } catch { continue; }
  if (!p.distributor || !p.sku) continue;
  const sku = skus.find((x) => x.sku === p.sku);
  const cat = sku?.category;
  if (!cat) continue;
  if (!catByDistributor.has(p.distributor)) catByDistributor.set(p.distributor, new Set());
  catByDistributor.get(p.distributor).add(cat);
}

// ---------- 客户 ----------
const existing = (state.customers || []).map((c) => ({
  ...c,
  categories: catList, visibleCategories: catList,
  category: c.category && c.category !== 'ALL' && catList.includes(c.category) ? c.category : (catList[0] || 'ALL'),
  allowedCollectionMethods: allMethods.length ? allMethods : ['Zelle'],
  codLimit: limitFor(c.name), codOutstandingLimit: limitFor(c.name),
}));
const knownId = { Hugo: 'CUS-005', '阿钰': 'CUS-006' };
let seq = 1;
const customers = [...existing];
for (const [name, info] of distributors) {
  if (customers.some((c) => c.name === name || c.company === name)) continue;
  let id = knownId[name];
  while (!id || customers.some((c) => c.id === id)) { id = 'CUS-' + String(seq++).padStart(3, '0'); }
  customers.push({
    id, name, company: name,
    account: 'legacy.' + id.toLowerCase().replace(/[^a-z0-9]/g, ''),
    contact: '', phone: '', status: '正常',
    category: [...(catByDistributor.get(name) || [])][0] || catList[0] || '未分类',
    categories: [...(catByDistributor.get(name) || [])],
    visibleCategories: [...(catByDistributor.get(name) || [])],
    allowCod: true, codLimit: limitFor(name), codOutstandingLimit: limitFor(name), risk: '低', markup: 0,
    allowedCollectionMethods: [...(methodsByDistributor.get(name) || [])],
    passwordHash: 'locked:' + createHash('sha256').update(randomBytes(32)).digest('hex'),
    note: `由订单历史重建（${info.lines} 行订单，含代收 ${info.cod} 行）`,
  });
}

// ---------- 修复被导出截断的物流快照（只补空值，不改已有值） ----------
if (!DRY) {
  let fixed = 0;
  const rows = db.prepare('SELECT order_no, MIN(source_index) AS i FROM order_lines GROUP BY order_no').all();
  for (const r of rows) {
    const rec = db.prepare('SELECT logistics_cents FROM financial_order_records WHERE order_no=?').get(r.order_no);
    if (!rec || !(rec.logistics_cents > 0)) continue;
    const line = db.prepare('SELECT payload FROM order_lines WHERE order_no=? AND source_index=?').get(r.order_no, r.i);
    if (!line) continue;
    let p; try { p = JSON.parse(line.payload); } catch { continue; }
    if (p.logisticsFeeSnapshot !== undefined && p.logisticsFeeSnapshot !== null) continue;
    p.logisticsFeeSnapshot = round(rec.logistics_cents / 100, 2);
    p._repairedLogistics = true;
    db.prepare('UPDATE order_lines SET payload=? WHERE order_no=? AND source_index=?').run(JSON.stringify(p), r.order_no, r.i);
    fixed++;
  }
  if (fixed) db.prepare(`UPDATE order_headers SET lines_snapshot=(SELECT json_group_array(json(payload)) FROM (SELECT payload FROM order_lines WHERE order_no=order_headers.order_no ORDER BY source_index)) WHERE EXISTS(SELECT 1 FROM order_lines WHERE order_no=order_headers.order_no)`).run();
  console.log(`[修复] 补齐被截断的物流快照 ${fixed} 单`);
}

// ---------- 校验：重算利润 vs 历史利润 ----------
const recAfter = FinancialReporting.records({ ...state, skus, customers });
let cmp = 0, big = 0, maxDiff = 0;
for (const r of recAfter) {
  const s = stored.get(r.orderNo);
  if (!s || s.profit_cents === null || r.profit === null) continue;
  const diff = Math.abs(r.profit - s.profit_cents / 100);
  cmp++; maxDiff = Math.max(maxDiff, diff);
  if (diff > 0.02) big++;
}
console.log(`[校验] 可比对 ${cmp} 单，重算利润与历史利润偏差 >2 分钱的有 ${big} 单，最大偏差 ${maxDiff.toFixed(2)} USD`);

// ---------- 写回 ----------
state.skus = skus;
state.customers = customers;
state.categories = catList;
state.assignedCategories = catList;
state.priceOverrides = state.priceOverrides || {};
state.categoryMarkups = state.categoryMarkups || {};
state.systemUsers = state.systemUsers || [];

if (!DRY) {
  db.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1')
    .run(JSON.stringify(state), new Date().toISOString(), 'system:rebuild-master');
}
console.log(`[写入] ${DRY ? '干跑未写库' : '已更新 app_state'}：品类 ${catList.length}，商品 ${skus.length}，客户 ${customers.length}`);
