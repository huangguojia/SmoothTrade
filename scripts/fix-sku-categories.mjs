// 修正 SKU 品类：以订单明细 / 供应商任务里的品类为证据（Stamps、Peptides），
// 替换重建时误用的分类标签（中文）。仅改有证据的 SKU。
// 关键：写 app_state 前必须 delete state.orders，否则触发器会用旧快照覆盖 order_lines。
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.argv[2];
if (!dbPath) { console.error('usage: node fix-sku-categories.mjs <db>'); process.exit(3); }
const db = new DatabaseSync(dbPath);
const DRY = process.env.DRY === '1';

const hits = new Map(); // sku -> Map(cat -> {count, lastDate})
const bump = (sku, cat, date) => {
  if (!sku || !cat) return;
  if (!hits.has(sku)) hits.set(sku, new Map());
  const m = hits.get(sku);
  const cur = m.get(cat) || { count: 0, lastDate: '' };
  cur.count++;
  if (date >= cur.lastDate) cur.lastDate = date;
  m.set(cat, cur);
};
for (const l of db.prepare('SELECT payload FROM order_lines').all()) {
  let p; try { p = JSON.parse(l.payload); } catch { continue; }
  const date = String(p.date || p.orderDate || '');
  bump(p.sku, p.category, date);
  // 品类费率快照的 rules 里记录了本单实际命中的品类；仅当全单只涉及一个品类时可作为该行 SKU 的证据
  const rules = p.categoryFeeSnapshot?.rules || [];
  const distinct = [...new Set(rules.map((r) => r.category).filter(Boolean))];
  if (distinct.length === 1) bump(p.sku, distinct[0], date);
}
for (const t of db.prepare('SELECT payload FROM supplier_tasks').all()) {
  try { for (const it of JSON.parse(t.payload).items || []) bump(it.sku, it.category, String(JSON.parse(t.payload).orderDate || '')); } catch {}
}

const state = JSON.parse(db.prepare("SELECT payload FROM app_state WHERE id='1'").get().payload);
let fixed = 0;
const detail = [];
for (const k of state.skus) {
  const m = hits.get(k.sku);
  if (!m) continue;
  const ranked = [...m.entries()].sort((a, b) => b[1].count - a[1].count || (b[1].lastDate > a[1].lastDate ? 1 : -1));
  const cat = ranked[0][0];
  if (k.category !== cat) {
    if (detail.length < 6) detail.push(`${k.sku}:${k.category}→${cat}`);
    k.category = cat;
    fixed++;
  }
}
if (!DRY) {
  delete state.orders;
  db.prepare("UPDATE app_state SET payload=?, version=version+1, updated_at=?, updated_by='system:fix-sku-categories' WHERE id='1'")
    .run(JSON.stringify(state), new Date().toISOString());
}
console.log(`[品类修正] ${fixed} 个 SKU（样例 ${detail.join('、')}）；证据覆盖 ${hits.size} 个 SKU`);
