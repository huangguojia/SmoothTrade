#!/usr/bin/env node
/**
 * 本地运行适配器：在无 wrangler 的机器上跑起 ProfitFlow Worker bundle。
 *
 * 原理：
 *  1) node:sqlite 建内存库，按序执行 drizzle/*.sql（27 个迁移）—— 与 D1 同为 SQLite；
 *  2) 把 data/*.jsonl 真实业务数据导入各业务表（不含 app_state，按备份说明该字段未导出）；
 *  3) 构造最小 app_state（systemUsers + 空业务数组），让内置/自建账号可登录；
 *  4) 用 D1 兼容层（prepare/bind/all/first/run/batch）+ 内存 R2（FILES）包装 env；
 *  5) node:http 把请求转成标准 Request，交给 dist/server/index.js 的 default.fetch。
 *
 * 仅开发期使用，不进 bundle。生产仍部署到 Cloudflare Workers + D1 + R2。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.resolve(__dirname, '..');
const ROOT = path.resolve(SOURCE, '..');
const DATA = path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

// ---------- 1. 建库 + 迁移 ----------
const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys=OFF;');
const migrationFiles = fs.readdirSync(path.join(SOURCE, 'drizzle'))
  .filter((f) => f.endsWith('.sql')).sort();
let applied = 0;
for (const f of migrationFiles) {
  const sql = fs.readFileSync(path.join(SOURCE, 'drizzle', f), 'utf8');
  for (const stmt of sql.split('--> statement-breakpoint')) {
    if (!stmt.trim()) continue;
    try { db.exec(stmt); } catch (e) {
      // 兼容性错误（如已存在的列/触发器）在全新内存库不应出现，直接报错便于定位
      console.error(`[migrate] ${f}: ${e.message}`);
      throw e;
    }
  }
  applied++;
}
console.log(`[db] 应用迁移 ${applied} 个`);

// ---------- 2. 导入 data/*.jsonl 真实业务数据 ----------
function importJsonl(table) {
  const file = path.join(DATA, `${table}.jsonl`);
  if (!fs.existsSync(file)) return 0;
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  let count = 0;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
  );
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let rows;
    try { rows = JSON.parse(line); } catch { continue; }
    if (!Array.isArray(rows)) rows = [rows];
    for (const row of rows) {
      const values = cols.map((c) => {
        const v = row[c];
        if (v === undefined || v === null) return null;
        if (typeof v === 'object') return JSON.stringify(v);
        if (typeof v === 'boolean') return v ? 1 : 0;
        return v;
      });
      try { insert.run(...values); count++; } catch (e) {
        // 忽略单行冲突/截断字段导致的导入失败，保证整体可启动
      }
    }
  }
  return count;
}
let imported = 0;
const dataTables = fs.readdirSync(DATA).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6));
for (const t of dataTables) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  if (!exists) continue;
  imported += importJsonl(t);
}
console.log(`[db] 导入业务数据 ${imported} 行（${dataTables.length} 张表）`);

// ---------- 3. 构造最小 app_state（可登录）----------
// 密码用 SHA-256（与 worker 的 hash() 一致，非 pbkdf2$ 前缀走纯 SHA-256 比对）
import { createHash, randomBytes } from 'node:crypto';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const PASS = 'admin123';
const users = [
  { id: 'u-admin', username: 'admin', role: '管理员', status: '正常', passwordHash: sha256(PASS) },
  { id: 'u-ops', username: 'operations', role: '运营', status: '正常', passwordHash: sha256(PASS) },
  { id: 'u-fin', username: 'finance', role: '财务', status: '正常', passwordHash: sha256(PASS) },
];
// 演示用分销商档案：分销商账号存在 customers 里（account + passwordHash），不在 systemUsers
const demoCustomers = [
  {
    id: 'c-demo', name: 'Demo Distributor', company: 'Demo Distributor', account: 'distributor',
    contact: 'demo@example.com', phone: '—', status: '正常', category: 'ALL',
    categories: ['ALL'], visibleCategories: ['ALL'],
    allowCod: true, codLimit: 10000, codOutstandingLimit: 10000, risk: '低', markup: 0,
    passwordHash: sha256(PASS),
  },
];
const seedState = {
  skus: [], orders: [], purchases: [], customers: demoCustomers, systemUsers: users,
  categories: [], assignedCategories: [], auditLogs: [],
  priceOverrides: {}, categoryMarkups: {}, collectionMethodConfig: {},
};
db.prepare('INSERT OR IGNORE INTO app_state(id,payload,version,updated_at,updated_by) VALUES(1,?,1,?,?)')
  .run(JSON.stringify(seedState), new Date().toISOString(), 'system:dev-server');
console.log(`[auth] 内置账号 admin / operations / finance / distributor，密码：${PASS}（SHA-256）`);

// ---------- 4. D1 兼容层 + 内存 R2 ----------
const env = {
  PF_PORTAL_PASSWORD_KEY: process.env.PF_PORTAL_PASSWORD_KEY || randomBytes(32).toString('hex'),
  PERSISTENT_SESSION: process.env.PERSISTENT_SESSION || undefined,
  DB: {
    prepare(sql) {
      return {
        _args: [],
        bind(...args) { this._args = args; return this; },
        async first() { return db.prepare(sql).get(...this._args) ?? null; },
        async all() { return { results: db.prepare(sql).all(...this._args) }; },
        async run() {
          const r = db.prepare(sql).run(...this._args);
          return { meta: { changes: r.changes } };
        },
      };
    },
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  },
  FILES: {
    _o: new Map(),
    async put(k, v, meta) { this._o.set(k, { v, meta }); },
    async get(k) {
      const x = this._o.get(k);
      if (!x) return null;
      const body = typeof x.v === 'string' ? x.v : (x.v?.stream ? x.v : x.v);
      return { body, arrayBuffer: async () => new TextEncoder().encode(String(body)).buffer,
        httpMetadata: x.meta?.httpMetadata || {}, customMetadata: x.meta?.customMetadata || {} };
    },
    async head(k) {
      const x = this._o.get(k);
      return x ? { size: String(x.v ?? '').length, httpMetadata: x.meta?.httpMetadata || {},
        customMetadata: x.meta?.customMetadata || {} } : null;
    },
    async delete(k) { this._o.delete(k); },
    async list() { return { objects: [...this._o.keys()].map((key) => ({ key })) }; },
  },
};

// ---------- 5. 加载 bundle 并起 HTTP 服务 ----------
const bundleUrl = pathToFileURL(path.join(SOURCE, 'dist', 'server', 'index.js')).href;
const { default: worker } = await import(bundleUrl);
if (!worker || typeof worker.fetch !== 'function') throw new Error('bundle 未导出 default.fetch');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(url.href, {
      method: req.method,
      headers: { ...req.headers },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    });
    const response = await worker.fetch(request, env);
    const buf = Buffer.from(await response.arrayBuffer());
    const headers = Object.fromEntries(response.headers.entries());
    if (!headers['content-type'] && MIME[path.extname(url.pathname)])
      headers['content-type'] = MIME[path.extname(url.pathname)];
    res.writeHead(response.status, headers);
    res.end(buf);
  } catch (e) {
    console.error('[req]', e);
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('500 ' + e.message);
  }
});
server.listen(PORT, HOST, () => {
  console.log(`\n✅ ProfitFlow 本地服务已启动： http://${HOST}:${PORT}`);
  console.log(`   登录：admin / ${PASS}   （另有 operations / finance，同密码）`);
  console.log('   Ctrl+C 停止\n');
});
