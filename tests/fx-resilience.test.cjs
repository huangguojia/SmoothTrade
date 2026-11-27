const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const hour = 3600000;
let now = Date.parse('2026-11-22T12:00:00Z');
let primaryAvailable = true;
let secondaryAvailable = true;
let calls = 0;
const published = now - 25 * hour;
const cache = new Map();
const ctx = vm.createContext({
  console, AbortSignal, Date: class extends Date { static now() { return now; } },
  fetch: async url => {
    calls++;
    if (url.includes('frankfurter')) return {ok:secondaryAvailable, json:async () => ({date:'2026-11-20',base:'USD',quote:'CNY',rate:7})};
    return {ok:primaryAvailable, json:async () => ({result:'success',base_code:'USD',rates:{CNY:6.9},
      time_last_update_unix:published / 1000,time_next_update_unix:(published + 24 * hour) / 1000})};
  }
});
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0]
  .replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),ctx);
const env = {DB:{prepare() { return {bind(key,value) { return {
  first:async () => cache.has(key) ? {payload:cache.get(key)} : null,
  run:async () => cache.set(key,value)
}; }}; }}};

(async () => {
  const primary = await ctx.latestUsdCny(env);
  assert.equal(primary.rate,6.9);
  assert.equal(primary.validUntil,published + 36 * hour);
  now = primary.refreshAt + 1;
  assert.equal((await ctx.latestUsdCny(env)).validUntil,primary.validUntil);
  primaryAvailable = false;
  now = primary.validUntil - 1;
  assert.equal((await ctx.latestUsdCny(env)).source,primary.source);
  now++;
  const backup = await ctx.latestUsdCny(env);
  assert.equal(backup.source,'Frankfurter / ECB');
  assert.equal(backup.updatedAt,'2026-11-20T00:00:00.000Z');
  assert.equal(backup.validUntil,Date.parse('2026-11-23T20:00:00Z'));
  assert.equal(ctx.ecbNextPublication(Date.parse('2026-04-02')),Date.parse('2026-04-07T20:00:00Z'));
  assert.equal(ctx.ecbNextPublication(Date.parse('2026-12-24')),Date.parse('2026-12-28T20:00:00Z'));

  const state = {skus:[{sku:'A',currency:'CNY',channel1:7},{sku:'B',currency:'USD',channel1:2}]};
  const lines = [{orderNo:'TEST',sku:'A',sourceUnitPrice:70}];
  const before = calls;
  await assert.rejects(ctx.applyOrderFx(env,state,lines,true,'old'),/已变化/);
  assert.equal(lines[0].fxLockedAt,undefined);
  await ctx.applyOrderFx(env,state,lines,true,ctx.fxId(backup));
  assert.equal(lines[0].salePrice,10);
  const manual = {...backup,source:'财务确认',rate:8,confirmedAt:new Date(now).toISOString(),validUntil:now+24*hour};
  cache.set('finance:A',JSON.stringify(manual));
  assert.equal((await ctx.orderReviewQuote(env,'A',true)).rate,8);
  assert.equal((await ctx.orderReviewQuote(env,'B',true)).rate,7);
  const supplierLines = [{orderNo:'A',sku:'B',sourceUnitPrice:10,fulfillmentMode:'supplier',supplierPurchaseSnapshot:{currency:'CNY',unitCents:800}}];
  await assert.rejects(ctx.applyOrderFx(env,state,supplierLines,true,null),/已变化/);
  await ctx.applyOrderFx(env,state,supplierLines,true,ctx.fxId(manual));
  assert.equal(supplierLines[0].fxQuote.rate,8);
  assert.equal(supplierLines[0].salePrice,10);
  assert.equal(calls,before,'Submitting the reviewed quote never contacts providers');

  now = manual.validUntil;
  secondaryAvailable = false;
  await assert.rejects(ctx.orderReviewQuote(env,'A',true),/过期/);
  const usdLines = [{orderNo:'USD',sku:'B',sourceUnitPrice:10}];
  await ctx.applyOrderFx(env,state,usdLines,true,null);
  assert.equal(usdLines[0].salePrice,10);
  assert.equal(usdLines[0].fxQuote.quote,'USD');
  assert.equal(calls,before);
  await assert.rejects(ctx.latestUsdCny(env),/暂不可用/);
  console.log('PASS delayed publication, dated ECB fallback, quote confirmation, expiry and USD-only review');
})().catch(error => {console.error(error);process.exitCode=1;});
