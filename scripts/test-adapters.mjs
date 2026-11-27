#!/usr/bin/env node
/**
 * 生产适配层自测：R2 落盘实现（scripts/lib/r2-fs.mjs）。
 * 重点验证「写入形态多样性」——worker 里既有字符串也有 ReadableStream / Blob / Uint8Array，
 * 以及「跨进程可读」——新开一个 bucket 实例仍能读到同样的内容与元数据。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFsBucket } from './lib/r2-fs.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-r2-'));
const bucket = createFsBucket(root);
let pass = 0;
const fails = [];
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fails.push(name); console.log(`FAIL ${name} ${detail}`); }
};

const enc = new TextEncoder();

// 1. 字符串
await bucket.put('sku-images/A-1.txt', 'hello 图片', { httpMetadata: { contentType: 'text/plain' } });
const s1 = await bucket.get('sku-images/A-1.txt');
check('字符串写入后可读', s1 && (await s1.text()) === 'hello 图片');
check('httpMetadata 保留', s1.httpMetadata.contentType === 'text/plain', JSON.stringify(s1.httpMetadata));

// 2. Buffer
await bucket.put('payment-proofs/c-1/draft-x/p.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
const b1 = await bucket.get('payment-proofs/c-1/draft-x/p.png');
check('Buffer 写入字节一致', b1 && Buffer.compare(Buffer.from(await b1.arrayBuffer()), Buffer.from([0x89, 0x50, 0x4e, 0x47])) === 0);

// 3. ReadableStream（worker 上传图片走的正是这条）
const stream = new ReadableStream({
  start(controller) { controller.enqueue(enc.encode('stream-body')); controller.close(); },
});
await bucket.put('staged/s1.jpg', stream, { customMetadata: { owner: 'operations' } });
const s2 = await bucket.get('staged/s1.jpg');
check('ReadableStream 写入', s2 && (await s2.text()) === 'stream-body');
check('customMetadata 保留', s2.customMetadata.owner === 'operations', JSON.stringify(s2.customMetadata));

// 4. Blob
await bucket.put('staged/b1.webp', new Blob([enc.encode('blob-body')], { type: 'image/webp' }));
const bl = await bucket.get('staged/b1.webp');
check('Blob 写入', bl && (await bl.text()) === 'blob-body');

// 5. head 与大小
const h = await bucket.head('staged/s1.jpg');
check('head 返回正确 size', h && h.size === 'stream-body'.length, JSON.stringify(h?.size));
check('head 不存在的 key 返回 null', (await bucket.head('nope')) === null);

// 6. 中文 + 特殊字符 key 不破路径
const weird = 'supplier-settlements/结算 单#1/凭证.pdf';
await bucket.put(weird, Buffer.from('pdf'));
check('中文/空格/# key 可往返', (await bucket.get(weird)) !== null);
check('中文 key 归档后目录仍平铺', fs.readdirSync(root).filter((f) => !f.endsWith('.meta.json')).length === 5,
  String(fs.readdirSync(root).length));

// 7. list 前缀
const all = await bucket.list();
const staged = await bucket.list({ prefix: 'staged/' });
check('list 全量 5 个', all.objects.length === 5, String(all.objects.length));
check('list 前缀过滤', staged.objects.length === 2, String(staged.objects.length));

// 8. 跨实例可读（模拟进程重启）
const bucket2 = createFsBucket(root);
const reread = await bucket2.get('payment-proofs/c-1/draft-x/p.png');
check('新实例读取旧写入（重启不丢）', reread !== null);

// 9. delete
await bucket.delete('staged/s1.jpg');
check('delete 后 get 为空', (await bucket.get('staged/s1.jpg')) === null);
check('delete 后 head 为空', (await bucket.head('staged/s1.jpg')) === null);
check('delete 不影响同前缀其他对象', (await bucket.get('staged/b1.webp')) !== null);

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.error('失败项：' + fails.join(', ')); process.exit(1); }
