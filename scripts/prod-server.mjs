#!/usr/bin/env node
/**
 * ProfitFlow 生产运行层 —— 把 Cloudflare Worker bundle 跑在普通 Linux 服务器上。
 *
 * 与 dev-server.mjs 的区别（dev-server 保持不动，仅用于本地开发）：
 *   1) 数据库落地为文件而不是 :memory:，进程重启数据不丢；
 *   2) 迁移按 _pf_migrations 记账，只执行未应用的那几个；
 *   3) R2 对象落地到磁盘目录，不再用内存 Map（重启后附件仍在）；
 *   4) 业务数据导入与账号 seed 只在「首次初始化」时做一次，之后不再覆盖；
 *   5) 适配反向代理（X-Forwarded-Proto / X-Forwarded-For）、多值 Set-Cookie、
 *      优雅退出、/__health 探活，符合 systemd 托管要求。
 *
 * 环境变量：
 *   PF_DATA_DIR          数据根目录，默认 /opt/profitflow/data
 *   PF_PORT / PF_HOST    监听端口/地址，默认 8787 / 127.0.0.1
 *   PF_ADMIN_PASSWORD    首次初始化时 admin/operations/finance/distributor 的密码
 *   PF_SEED=0            跳过首次业务数据导入与账号 seed
 *   PERSISTENT_SESSION   'true' 时会话不过期（默认不设，30 天滑动续期）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createFsBucket } from './lib/r2-fs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.resolve(__dirname, '..');
const ROOT = path.resolve(SOURCE, '..');
const DATA_DIR = path.resolve(process.env.PF_DATA_DIR || '/opt/profitflow/data');
const DB_FILE = path.join(DATA_DIR, 'profitflow.db');
const FILES_DIR = path.join(DATA_DIR, 'files');
/** 首次初始化时导入的 jsonl 业务数据目录（与运行数据目录分开，避免 seed 文件混进 data/） */
const SEED_DIR = path.resolve(process.env.PF_SEED_DIR || path.join(ROOT, 'data'));
const PORT = Number(process.env.PF_PORT || 8787);
const HOST = process.env.PF_HOST || '127.0.0.1';
const SEED = process.env.PF_SEED !== '0';
const ADMIN_PASSWORD = process.env.PF_ADMIN_PASSWORD || 'admin123';

const t0 = Date.now();
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const fatal = (msg, e) => { console.error(`[fatal] ${msg}`, e || ''); process.exit(1); };

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(FILES_DIR, { recursive: true });

// Keep the password derivation key outside SQLite, attachments and the web root.
function portalPasswordKey() {
  if (process.env.PF_PORTAL_PASSWORD_KEY) return process.env.PF_PORTAL_PASSWORD_KEY;
  const file = path.join(DATA_DIR, '.portal-password-key');
  if (!fs.existsSync(file)) {
    const temp = file + '.' + randomUUID();
    fs.writeFileSync(temp, randomBytes(32).toString('hex'), {flag:'wx', mode:0o600});
    try { fs.linkSync(temp, file); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    finally { fs.unlinkSync(temp); }
  }
  return fs.readFileSync(file, 'utf8').trim();
}

// ---------- 1. 打开数据库（WAL，持久） ----------
const fresh = !fs.existsSync(DB_FILE);
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode=WAL;');
db.exec('PRAGMA synchronous=NORMAL;');
db.exec('PRAGMA foreign_keys=OFF;');
db.exec('PRAGMA busy_timeout=5000;');
db.exec('CREATE TABLE IF NOT EXISTS _pf_migrations(name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
log(`[db] ${fresh ? '新建' : '打开已有'}数据库 ${DB_FILE}`);

// ---------- 2. 只跑未应用的迁移 ----------
const applied = new Set(db.prepare('SELECT name FROM _pf_migrations').all().map((r) => r.name));
const migrationDir = [path.join(SOURCE, 'drizzle'), path.join(SOURCE, 'dist', 'drizzle'), path.join(ROOT, 'dist', 'drizzle')]
  .find((p) => fs.existsSync(p));
if (!migrationDir) fatal('找不到 drizzle 迁移目录（源码部署查 source/drizzle，产物部署查 dist/drizzle）');
// 只认 4 位序号的正式迁移文件：打包时混进来的 macOS 元数据（._0000_*.sql）同样是 .sql 结尾，
// 若不收紧匹配会被当成迁移执行并写入记账表。
const MIGRATION_RE = /^\d{4}_.+\.sql$/;
const migrationFiles = fs.readdirSync(migrationDir).filter((f) => MIGRATION_RE.test(f)).sort();
let ran = 0;
for (const f of migrationFiles) {
  if (applied.has(f)) continue;
  const sql = fs.readFileSync(path.join(migrationDir, f), 'utf8');
  db.exec('BEGIN');
  try {
    for (const stmt of sql.split('--> statement-breakpoint')) {
      if (stmt.trim()) db.exec(stmt);
    }
    db.prepare('INSERT INTO _pf_migrations(name,applied_at) VALUES(?,?)').run(f, new Date().toISOString());
    db.exec('COMMIT');
    ran++;
  } catch (e) {
    db.exec('ROLLBACK');
    fatal(`迁移 ${f} 失败，已回滚`, e);
  }
}
log(`[db] 迁移：共 ${migrationFiles.length} 个，本次执行 ${ran} 个，历史已应用 ${applied.size} 个`);

// ---------- 3. 首次初始化：业务数据 + 账号 ----------
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function importJsonl(table) {
  const file = path.join(SEED_DIR, `${table}.jsonl`);
  if (!fs.existsSync(file)) return 0;
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  const insert = db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  let count = 0;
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
      try { insert.run(...values); count++; } catch { /* 单行冲突/截断字段跳过 */ }
    }
  }
  return count;
}

const hasState = db.prepare('SELECT 1 AS x FROM app_state WHERE id=1').get();
if (SEED && !hasState) {
  let imported = 0;
  if (fs.existsSync(SEED_DIR)) {
    for (const f of fs.readdirSync(SEED_DIR).filter((x) => x.endsWith('.jsonl'))) {
      const t = f.slice(0, -6);
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)) continue;
      imported += importJsonl(t);
    }
  }
  const passwordHash = sha256(ADMIN_PASSWORD);
  const seedState = {
    skus: [], orders: [], purchases: [],
    customers: [{
      id: 'c-demo', name: 'Demo Distributor', company: 'Demo Distributor', account: 'distributor',
      contact: 'demo@example.com', phone: '—', status: '正常', category: 'ALL',
      categories: ['ALL'], visibleCategories: ['ALL'],
      allowCod: true, codLimit: 10000, codOutstandingLimit: 10000, risk: '低', markup: 0,
      passwordHash,
    }],
    systemUsers: [
      { id: 'u-admin', username: 'admin', role: '管理员', status: '正常', passwordHash },
      { id: 'u-ops', username: 'operations', role: '运营', status: '正常', passwordHash },
      { id: 'u-fin', username: 'finance', role: '财务', status: '正常', passwordHash },
    ],
    categories: [], assignedCategories: [], auditLogs: [],
    priceOverrides: {}, categoryMarkups: {}, collectionMethodConfig: {},
  };
  db.prepare('INSERT OR IGNORE INTO app_state(id,payload,version,updated_at,updated_by) VALUES(1,?,1,?,?)')
    .run(JSON.stringify(seedState), new Date().toISOString(), 'system:prod-server');
  log(`[seed] 首次初始化完成：业务数据 ${imported} 行，账号 admin/operations/finance/distributor 已创建`);
} else {
  log(`[seed] 跳过（${hasState ? 'app_state 已存在' : 'PF_SEED=0'}）`);
}

// ---------- 4. D1 兼容层 ----------
const env = {
  PF_PORTAL_PASSWORD_KEY: portalPasswordKey(),
  PERSISTENT_SESSION: process.env.PERSISTENT_SESSION || undefined,
  DB: {
    prepare(sql) {
      return {
        _args: [],
        bind(...args) { this._args = args; return this; },
        async first() {
          try { return db.prepare(sql).get(...this._args) ?? null; }
          catch (e) { throw new Error(`${e.message} | SQL: ${sql}`); }
        },
        async all() {
          try { return { results: db.prepare(sql).all(...this._args) }; }
          catch (e) { throw new Error(`${e.message} | SQL: ${sql}`); }
        },
        async run() {
          try { const r = db.prepare(sql).run(...this._args); return { meta: { changes: Number(r.changes) } }; }
          catch (e) { throw new Error(`${e.message} | SQL: ${sql}`); }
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
};

// ---------- 5. R2 兼容层（落盘，实现在 scripts/lib/r2-fs.mjs） ----------
env.FILES = createFsBucket(FILES_DIR);

// ---------- 6. 加载 bundle ----------
const bundlePath = path.join(SOURCE, 'dist', 'server', 'index.js');
if (!fs.existsSync(bundlePath)) fatal(`缺少构建产物 ${bundlePath}，先执行 npm run build`);
const { default: worker } = await import(pathToFileURL(bundlePath).href);
if (!worker || typeof worker.fetch !== 'function') fatal('bundle 未导出 default.fetch');
log(`[boot] bundle 已加载 ${(fs.statSync(bundlePath).size / 1024).toFixed(0)} KB`);

// ---------- 7. HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  if (req.url === '/__health') {
    let ok = false;
    try { ok = !!db.prepare('SELECT 1 AS x').get(); } catch { ok = false; }
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok, uptime: Math.round(process.uptime()), version: db.prepare('SELECT MAX(name) AS v FROM _pf_migrations').get()?.v || null }));
    return;
  }
  const started = Date.now();
  try {
    const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http');
    const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
    const url = new URL(req.url, `${proto}://${host}`);

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else headers.set(k, v);
    }
    if (body && !headers.has('content-length')) headers.set('content-length', String(body.byteLength));

    const request = new Request(url.href, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    });

    const response = await worker.fetch(request, env);
    const buf = Buffer.from(await response.arrayBuffer());

    const outHeaders = {};
    for (const [k, v] of response.headers.entries()) {
      if (k.toLowerCase() === 'set-cookie') continue;
      outHeaders[k] = v;
    }
    const cookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
    if (cookies.length) outHeaders['set-cookie'] = cookies;
    if (!outHeaders['content-type']) {
      const ext = path.extname(url.pathname);
      if (MIME[ext]) outHeaders['content-type'] = MIME[ext];
    }
    outHeaders['x-response-time'] = `${Date.now() - started}ms`;

    res.writeHead(response.status, outHeaders);
    res.end(buf);
  } catch (e) {
    console.error(`[req] ${req.method} ${req.url} →`, e);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '服务器内部错误', detail: String(e.message || e) }));
    } else res.end();
  }
});
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;
server.requestTimeout = 0;

server.listen(PORT, HOST, () => {
  log(`[boot] ProfitFlow 已监听 http://${HOST}:${server.address().port}  (启动耗时 ${Date.now() - t0}ms)`);
});

const shutdown = (sig) => {
  log(`[stop] 收到 ${sig}，正在关闭`);
  server.close(() => {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); db.close(); } catch { /* ignore */ }
    log('[stop] 已退出');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 8000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => { console.error('[uncaught]', e); shutdown('uncaughtException'); });
process.on('unhandledRejection', (e) => { console.error('[unhandledRejection]', e); });
