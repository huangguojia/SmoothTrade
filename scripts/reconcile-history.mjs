// 历史账目对齐：用财务凭证（financial_order_records.provenance / 金额）反补订单行里被导出截断的成本字段。
// 只补缺失字段（不改已有值），并打 _reconciled 标记；每轮重算后仅处理仍有偏差的单。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DB = process.argv[2];
const DRY = process.argv.includes('--dry');
const db = new DatabaseSync(DB);
const round = (v, d = 4) => Math.round((v + Number.EPSILON) * 10 ** d) / 10 ** d;

const financeSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'finance.js'), 'utf8');
const FinancialReporting = new Function(financeSrc + '\nreturn FinancialReporting;')();

const loadState = () => JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
const rebuildSnapshots = () => db.prepare(`UPDATE order_headers SET lines_snapshot=(
  SELECT json_group_array(json(payload)) FROM (SELECT payload FROM order_lines WHERE order_no=order_headers.order_no ORDER BY source_index)
) WHERE EXISTS(SELECT 1 FROM order_lines WHERE order_no=order_headers.order_no)`).run();

const ledger = new Map(db.prepare('SELECT order_no,logistics_cents,product_cost_cents,profit_cents,eligible,provenance FROM financial_order_records').all().map((r) => [r.order_no, r]));

let touched = 0;
for (let pass = 0; pass < 3; pass++) {
  const state = loadState();
  const recs = FinancialReporting.records(state);
  let changed = 0;

  for (const r of recs) {
    const s = ledger.get(r.orderNo);
    if (!s || !s.eligible || s.profit_cents === null || r.profit === null) continue;
    const diff = Math.abs(r.profit - s.profit_cents / 100);
    if (diff <= 0.02) continue;

    let prov = null;
    try { prov = JSON.parse(s.provenance); } catch {}
    const unitBySku = new Map((prov?.sources || []).filter((x) => x.unitPurchaseCost > 0).map((x) => [x.sku, x.unitPurchaseCost]));

    const lines = db.prepare('SELECT source_index,payload FROM order_lines WHERE order_no=? ORDER BY source_index').all(r.orderNo);
    for (let i = 0; i < lines.length; i++) {
      const p = JSON.parse(lines[i].payload);
      let dirty = false;
      // 1) 采购成本：行里没有锁定快照，且凭证里有该 SKU 当时单价
      if (p.purchasePriceSnapshot === undefined || p.purchasePriceSnapshot === null) {
        const unit = unitBySku.get(p.sku);
        if (unit > 0) {
          p.purchasePriceSnapshot = round(unit);
          p.purchasePriceSource = 'sku_purchase_price_locked';
          p._reconciledCost = true; dirty = true;
        }
      }
      // 2) 物流成本：行里既无实际成本也无快照时，用凭证金额回填首行
      if (i === 0 && (p.shippingCost === undefined || p.shippingCost === null) && (p.shippingCostSnapshot === undefined || p.shippingCostSnapshot === null)) {
        if (s.logistics_cents !== null && Math.abs((s.logistics_cents / 100) - r.logistics) > 0.02) {
          p.shippingCost = round(s.logistics_cents / 100, 2);
          p._reconciledLogistics = true; dirty = true;
        }
      }
      if (dirty) {
        if (!DRY) db.prepare('UPDATE order_lines SET payload=? WHERE order_no=? AND source_index=?').run(JSON.stringify(p), r.orderNo, lines[i].source_index);
        changed++;
      }
    }
  }
  if (!DRY && changed) rebuildSnapshots();
  touched += changed;
  console.log(`[第 ${pass + 1} 轮] 修正字段 ${changed} 处`);
  if (!changed) break;
}

const state = loadState();
const recs = FinancialReporting.records(state);
let cmp = 0, bad = 0, max = 0;
for (const r of recs) {
  const s = ledger.get(r.orderNo);
  if (!s || s.profit_cents === null || r.profit === null) continue;
  cmp++;
  const d = Math.abs(r.profit - s.profit_cents / 100);
  max = Math.max(max, d);
  if (d > 0.02) bad++;
}
const t = FinancialReporting.totals(recs);
const stored = db.prepare('SELECT sum(profit_cents) p FROM financial_order_records WHERE eligible=1 AND profit_cents IS NOT NULL').get();
console.log(`[对齐结果] 可比 ${cmp} 单，仍有偏差 ${bad} 单，最大 ${max.toFixed(2)} USD；重算利润 ${t.profit} vs 历史 ${(stored.p / 100).toFixed(2)}`);
