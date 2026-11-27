// 补迁缺失数据：orders / order_lines / supplier_accounts 等
// 关键修复：只绑定行里真实存在的列，缺失列交给 DDL 默认值；无默认值的 NOT NULL 列按表给兜底。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const DB = process.argv[2];
const SEED_DIR = process.argv[3];
const ONLY = process.argv.slice(4);

const db = new DatabaseSync(DB);

// 仅对这些列做兜底（NOT NULL 且无 DEFAULT）
const FALLBACK = {
  supplier_accounts: {
    password_hash: () => 'locked:' + createHash('sha256').update(randomBytes(32)).digest('hex'),
    created_at: () => new Date().toISOString(),
    updated_at: () => new Date().toISOString(),
  },
};

/**
 * 导出工具会把超长字段截断成 `… [truncated for model]`，导致 JSON 不闭合。
 * 这里按最后一个完整的 `"key":"value"` 边界收尾，保住前面的业务字段（SKU/价格/状态/收件人都在前面），
 * 只丢尾部备注类字段，并打 _repaired 标记，避免把修复过的行当成原始数据。
 */
function repairTruncatedJson(text) {
  if (typeof text !== 'string') return null;
  if (!text.includes('[truncated for model]')) return null;
  const cut = text.indexOf('… [truncated for model]');
  let head = text.slice(0, cut);
  // 退到最后一个完整的逗号分隔边界
  for (let i = head.length - 1; i > 0; i--) {
    if (head[i] !== ',') continue;
    const candidate = head.slice(0, i) + '}';
    try {
      const obj = JSON.parse(candidate);
      obj._repaired = true;
      obj._truncatedAt = cut;
      return JSON.stringify(obj);
    } catch { /* 继续往前退 */ }
  }
  return null;
}

let snapshotsRebuilt = 0;

function importTable(table) {
  const file = path.join(SEED_DIR, `${table}.jsonl`);
  if (!fs.existsSync(file)) return { table, imported: 0, failed: 0, skipped: 'no file' };
  const info = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!info.length) return { table, imported: 0, failed: 0, skipped: 'no table' };
  const cols = info.map((c) => c.name);
  const fallback = FALLBACK[table] || {};
  let imported = 0, failed = 0, repaired = 0, ignored = 0;
  const errors = new Map();
  const stmts = new Map();

  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let rows;
    try { rows = JSON.parse(line); } catch { failed++; errors.set('bad json', (errors.get('bad json') || 0) + 1); continue; }
    if (!Array.isArray(rows)) rows = [rows];
    for (const row of rows) {
      // order_headers.lines_snapshot 是冗余快照，截断时先占位，导入后由 order_lines 重建
      if (table === 'order_headers' && typeof row.lines_snapshot === 'string' && row.lines_snapshot.includes('[truncated for model]')) {
        row.lines_snapshot = '[]';
        snapshotsRebuilt++;
      }
      // 只取该表真实列里、且在行中有非 undefined 值的列
      const use = cols.filter((c) => row[c] !== undefined);
      for (const c of cols) if (!use.includes(c) && fallback[c]) use.push(c);
      let rowBroken = false;
      const values = use.map((c) => {
        let v = row[c];
        if (v === undefined) v = fallback[c] ? fallback[c]() : null;
        if (v === null) return null;
        if (typeof v === 'string' && v.includes('[truncated for model]')) {
          const fixed = repairTruncatedJson(v);
          if (fixed) { repaired++; v = fixed; } else { rowBroken = true; }
        }
        if (typeof v === 'object') return JSON.stringify(v);
        if (typeof v === 'boolean') return v ? 1 : 0;
        return v;
      });
      if (rowBroken) { failed++; errors.set('截断且无法修复', (errors.get('截断且无法修复') || 0) + 1); continue; }
      const sql = `INSERT OR IGNORE INTO ${table} (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`;
      let stmt = stmts.get(sql);
      if (!stmt) { stmt = db.prepare(sql); stmts.set(sql, stmt); }
      try {
        const r = stmt.run(...values);
        if (Number(r.changes)) imported++; else ignored++;
      }
      catch (e) { failed++; const k = e.message.slice(0, 90); errors.set(k, (errors.get(k) || 0) + 1); }
    }
  }
  return { table, imported, failed, ignored, repaired, errors: [...errors.entries()] };
}

const tables = ONLY.length ? ONLY
  : fs.readdirSync(SEED_DIR).filter((f) => f.endsWith('.jsonl') && !f.startsWith('._')).map((f) => f.slice(0, -6));

for (const t of tables) {
  const before = (() => { try { return db.prepare(`SELECT count(*) c FROM ${t}`).get().c; } catch { return -1; } })();
  const r = importTable(t);
  const after = (() => { try { return db.prepare(`SELECT count(*) c FROM ${t}`).get().c; } catch { return -1; } })();
  if (r.skipped) { console.log(`SKIP  ${t} (${r.skipped})`); continue; }
  const flag = r.failed ? 'WARN' : 'OK  ';
  console.log(`${flag}  ${t}: ${before} → ${after} (新增 ${after - before}, 尝试 ${r.imported}, 跳过重复 ${r.ignored}, 修复截断 ${r.repaired}, 失败 ${r.failed})`);
  if (r.failed) for (const [msg, n] of r.errors.slice(0, 3)) console.log(`        ×${n} ${msg}`);
}

// order_headers.lines_snapshot 重建：以 order_lines 为唯一真源（等价于 0022/0026 触发器的口径）
if (tables.includes('order_headers') && tables.includes('order_lines')) {
  try {
    const n = db.prepare(`UPDATE order_headers SET lines_snapshot=(
      SELECT json_group_array(json(payload)) FROM (SELECT payload FROM order_lines WHERE order_no=order_headers.order_no ORDER BY source_index)
    ) WHERE EXISTS(SELECT 1 FROM order_lines WHERE order_no=order_headers.order_no)`).run();
    console.log(`FIX   order_headers.lines_snapshot 由 order_lines 重建：${n.changes} 行（其中截断占位 ${snapshotsRebuilt}）`);
  } catch (e) { console.log('FIX   lines_snapshot 重建失败', e.message); }
}
