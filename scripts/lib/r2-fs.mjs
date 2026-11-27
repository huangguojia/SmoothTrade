/**
 * R2 兼容层：把 Cloudflare R2 的对象语义映射到本地磁盘。
 *
 * 只依赖 node:fs，可被 prod-server.mjs 引用，也可被测试单独引用。
 * 存储布局（全部平铺在 root 下，用 base64url(key) 作文件名，避免 key 里的
 * `/`、中文、空格在文件系统上引发路径问题）：
 *   <root>/<base64url(key)>            对象内容
 *   <root>/<base64url(key)>.meta.json  原 key、大小、httpMetadata、customMetadata
 */
import fs from 'node:fs';
import path from 'node:path';

export const encodeKey = (key) => Buffer.from(String(key)).toString('base64url');

export async function toBuffer(value) {
  if (value == null) return Buffer.alloc(0);
  if (typeof value === 'string') return Buffer.from(value);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value.arrayBuffer === 'function') return Buffer.from(await value.arrayBuffer());
  if (typeof value.getReader === 'function') return Buffer.from(await new Response(value).arrayBuffer());
  return Buffer.from(String(value));
}

export function createFsBucket(root) {
  fs.mkdirSync(root, { recursive: true });
  const bodyPath = (key) => path.join(root, encodeKey(key));
  const metaPath = (key) => path.join(root, `${encodeKey(key)}.meta.json`);

  function readMeta(key) {
    try { return JSON.parse(fs.readFileSync(metaPath(key), 'utf8')); }
    catch { return { key, size: 0, httpMetadata: {}, customMetadata: {} }; }
  }

  return {
    root,
    async put(key, value, meta = {}) {
      const buf = await toBuffer(value);
      const body = bodyPath(key);
      fs.writeFileSync(`${body}.tmp`, buf);
      fs.renameSync(`${body}.tmp`, body);
      fs.writeFileSync(metaPath(key), JSON.stringify({
        key,
        size: buf.byteLength,
        httpMetadata: meta.httpMetadata || {},
        customMetadata: meta.customMetadata || {},
        uploadedAt: new Date().toISOString(),
      }));
    },
    async get(key) {
      if (!fs.existsSync(bodyPath(key))) return null;
      const buf = fs.readFileSync(bodyPath(key));
      const meta = readMeta(key);
      return {
        body: buf,
        size: buf.byteLength,
        arrayBuffer: async () => buf,
        text: async () => buf.toString('utf8'),
        httpMetadata: meta.httpMetadata || {},
        customMetadata: meta.customMetadata || {},
      };
    },
    async head(key) {
      if (!fs.existsSync(bodyPath(key))) return null;
      const st = fs.statSync(bodyPath(key));
      const meta = readMeta(key);
      return { size: st.size, httpMetadata: meta.httpMetadata || {}, customMetadata: meta.customMetadata || {} };
    },
    async delete(key) {
      for (const p of [bodyPath(key), metaPath(key)]) if (fs.existsSync(p)) fs.unlinkSync(p);
    },
    async list(opts = {}) {
      const prefix = opts.prefix || '';
      const limit = Number(opts.limit || 1000);
      const out = [];
      for (const f of fs.readdirSync(root)) {
        if (f.endsWith('.meta.json') || f.endsWith('.tmp')) continue;
        const meta = readMeta(Buffer.from(f, 'base64url').toString('utf8'));
        if (meta.key.startsWith(prefix)) out.push({ key: meta.key, size: meta.size });
        if (out.length >= limit) break;
      }
      return { objects: out, truncated: out.length >= limit };
    },
  };
}
