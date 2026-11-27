// 回填 SKU 分销价（salePrice/distributorPrice）与商品名——数据源：order_lines 成交价、supplier_tasks/quote_history 商品名
// 关键：写 app_state 前必须 delete state.orders，否则 normalize_orders_update 触发器会用旧快照覆盖 order_lines
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.argv[2];
if (!dbPath) { console.error('usage: node backfill-sale-meta.mjs <db>'); process.exit(3); }
const db = new DatabaseSync(dbPath);
const DRY = process.env.DRY === '1';

// ---------- 成交价：sku -> value -> count ----------
const priceHits = new Map();
const latest = new Map(); // sku -> { price, date }
for (const l of db.prepare('SELECT payload FROM order_lines').all()) {
  let p; try { p = JSON.parse(l.payload); } catch { continue; }
  const sku = p.sku; if (!sku) continue;
  const price = Number(p.distributorPrice ?? p.salePrice);
  if (!(price > 0)) continue;
  const date = String(p.date || p.orderDate || '');
  if (!priceHits.has(sku)) priceHits.set(sku, new Map());
  const m = priceHits.get(sku);
  m.set(price, (m.get(price) || 0) + 1);
  const cur = latest.get(sku);
  if (!cur || date >= cur.date) latest.set(sku, { price, date });
}

// ---------- 名称：sku -> name -> count ----------
const names = new Map();
const bump = (sku, name) => {
  if (!sku || !name || String(name) === String(sku)) return;
  if (!names.has(sku)) names.set(sku, new Map());
  const m = names.get(sku);
  m.set(name, (m.get(name) || 0) + 1);
};
for (const t of db.prepare('SELECT payload FROM supplier_tasks').all()) {
  try { for (const it of JSON.parse(t.payload).items || []) bump(it.sku, it.name); } catch {}
}
for (const q of db.prepare('SELECT payload FROM quote_history').all()) {
  try { for (const it of JSON.parse(q.payload).items || []) bump(it.sku, it.name); } catch {}
}
const topName = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];

// ---------- 应用 ----------
const row = db.prepare("SELECT payload FROM app_state WHERE id='1'").get();
const state = JSON.parse(row.payload);
let sp = 0, nm = 0;
const detail = [];
for (const k of state.skus) {
  if (!Number(k.salePrice) && priceHits.has(k.sku)) {
    const m = priceHits.get(k.sku);
    const ranked = [...m.entries()].sort((a, b) => b[1] - a[1]);
    const maxC = ranked[0][1];
    const tied = ranked.filter(([, c]) => c === maxC);
    const chosen = tied.length === 1 ? tied[0][0] : (latest.get(k.sku)?.price ?? tied[0][0]);
    k.salePrice = chosen;
    k.distributorPrice = chosen; // 与 seed 结构一致
    k.priceSource = 'order-history';
    sp++;
    if (detail.length < 6) detail.push(`${k.sku}→$${chosen}`);
  }
  if ((!k.name || k.name === k.sku) && names.has(k.sku)) { k.name = topName(names.get(k.sku)); nm++; }
}

if (!DRY) {
  delete state.orders;
  db.prepare("UPDATE app_state SET payload=?, version=version+1, updated_at=?, updated_by='system:backfill-sale-meta' WHERE id='1'")
    .run(JSON.stringify(state), new Date().toISOString());
}
console.log(`[回填] salePrice ${sp} 个 SKU（样例 ${detail.join('、')}）；name ${nm} 个`);
console.log(`[覆盖] 有价 SKU ${priceHits.size}/397，有名 SKU ${names.size}/397（无源保持原样）`);
