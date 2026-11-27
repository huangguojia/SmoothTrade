import { readFileSync, readdirSync } from 'node:fs';

const files = readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort();
const PROTECTED = ['orders','order_headers','order_lines','financial_order_records','supplier_settlements','sessions','app_state'];
const DESTRUCTIVE = /\b(DROP\s+(TABLE|TRIGGER|COLUMN)|DELETE\s+FROM)\b/i;
let bad = [];

for (const f of files) {
  const s = readFileSync('drizzle/' + f, 'utf8');
  const head = s.split('\n').slice(0, 6).join('\n');
  if (DESTRUCTIVE.test(s) && !/@destructive:\s*\S/.test(head))
    bad.push(`${f}: 含破坏性 DDL 但头部缺少 -- @destructive: <reason>`);
}

const norm = readFileSync('drizzle/0022_normalized_orders.sql', 'utf8');
if (!/CREATE\s+TRIGGER/i.test(norm)) bad.push('0022: 订单同步触发器定义丢失');

if (bad.length) { bad.forEach(x => console.error('  ✗ ' + x)); process.exit(1); }
console.log(`PASS migration guard: ${files.length} migrations scanned; protected: ${PROTECTED.join(', ')}`);
console.log('NOTE: 行数/哈希不变校验需连接 D1 运行时，不在本静态脚本范围（见 CONVENTIONS.md）；本脚本只做 DDL 声明 + 触发器存在性校验。');
