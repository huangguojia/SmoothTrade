const fs = require('fs'), assert = require('assert/strict');
(async () => {
  const { ORDER_ACTIONS, WRITE_CONTRACTS } = await import('../shared/api-contracts.js');
  const src = fs.readFileSync('worker/index.js', 'utf8');

  // 源码提取：action === "xxx"
  const actions = new Set([...src.matchAll(/action\s*===\s*"([a-z_]+)"/g)].map(m => m[1]));
  // 源码提取：pathname === "/api/..." 与 startsWith('/api/...')
  const norm = p => p.replace(/\/\*$/, '').replace(/\/$/, '');
  const paths = new Set([
    ...[...src.matchAll(/pathname\s*===\s*"(\/api\/[a-z0-9/_-]+)"/g)].map(m => m[1]),
    ...[...src.matchAll(/pathname\.startsWith\(["'](\/api\/[a-z0-9/_-]+)["']\)/g)].map(m => m[1]),
  ].map(norm));

  // 正向：源码里每个 action/path 都必须已登记
  for (const a of actions) assert.ok(ORDER_ACTIONS[a], `未登记 action: ${a}`);
  for (const p of paths) assert.ok(Object.keys(WRITE_CONTRACTS).some(k => norm(k) === p), `未登记 path: ${p}`);
  // 反向：契约表里不能有源码中不存在的幽灵条目
  for (const a of Object.keys(ORDER_ACTIONS)) assert.ok(actions.has(a), `幽灵 action: ${a}`);
  for (const k of Object.keys(WRITE_CONTRACTS)) assert.ok(paths.has(norm(k)), `幽灵 path: ${k}`);

  assert.equal(actions.size, 23, 'action 数量漂移，请复核契约表');
  assert.deepEqual(WRITE_CONTRACTS['/api/reports/company-goods-margin'].roles,['finance']);
  assert.equal(paths.size, 15, 'path 数量漂移，请复核契约表');
  console.log(`PASS api contracts: ${actions.size} actions, ${paths.size} paths, no orphans`);
})().catch(e => { console.error(e); process.exitCode = 1; });
