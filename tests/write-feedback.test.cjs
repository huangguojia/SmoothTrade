const fs = require('fs'), vm = require('vm'), assert = require('assert/strict');
const app = fs.readFileSync('src/app.js', 'utf8');
const start = app.indexOf('async function withFeedback');
assert.ok(start > 0, 'withFeedback 未找到');
// 用大括号配平抽取整个函数体：函数体起始 { 是签名 ") {" 中那个，跳过默认参数 opts={} 的干扰
const sigEnd = app.indexOf(') {', start);
assert.ok(sigEnd > start, 'withFeedback 签名未找到');
const bodyOpen = sigEnd + 2; // 指向 ") {" 的 {
let depth = 0, end = -1;
for (let i = bodyOpen; i < app.length; i++) {
  if (app[i] === '{') depth++;
  else if (app[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
}
assert.ok(end > start, 'withFeedback 函数边界未确定');
const probe = { conflicts: 0 };
const ctx = vm.createContext({
  toast(){}, showSaveConflict(){ probe.conflicts++; },
});
vm.runInContext(app.slice(start, end), ctx);

(async () => {
  const mk = () => ({ textContent: '保存', disabled: false });

  // ① 成功：按钮恢复、显示成功文案
  let b = mk(), ok = false;
  await ctx.withFeedback(b, async () => { ok = true; return 'R'; }, { pending:'处理中…', success:'已保存' });
  assert.equal(ok, true);
  assert.equal(b.disabled, false); assert.equal(b.textContent, '保存');

  // ② 普通失败：toast 错误、按钮恢复、异常上抛
  b = mk(); let threw = false;
  try { await ctx.withFeedback(b, async () => { throw new Error('网络错误'); }); }
  catch (e) { threw = true; assert.equal(e.message, '网络错误'); }
  assert.equal(threw, true);
  assert.equal(b.disabled, false); assert.equal(b.textContent, '保存');

  // ③ 409 冲突：走冲突横幅、按钮恢复
  b = mk(); const before = probe.conflicts;
  try { await ctx.withFeedback(b, async () => { const e = new Error('冲突'); e.status = 409; throw e; }); } catch {}
  assert.equal(probe.conflicts, before + 1, '409 应触发 showSaveConflict');
  assert.equal(b.disabled, false); assert.equal(b.textContent, '保存');

  // ④ 无按钮：直接透传执行
  let ran = false;
  await ctx.withFeedback(null, async () => { ran = true; });
  assert.equal(ran, true);

  console.log('PASS withFeedback restores button on success/error/409 and passes through when no button');
})().catch(e => { console.error(e); process.exitCode = 1; });
