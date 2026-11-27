const fs = require('fs'), vm = require('vm'), assert = require('assert/strict');
const worker = fs.readFileSync('worker/index.js', 'utf8');

// 抽取两段纯函数，用显式起止标记（避免空行启发式失效）
function sliceBetween(startMarker, endMarker) {
  const s = worker.indexOf(startMarker);
  assert.ok(s > 0, `未找到起点 ${startMarker}`);
  const e = worker.indexOf(endMarker, s);
  assert.ok(e > s, `未找到终点 ${endMarker}`);
  return worker.slice(s, e);
}
const rateLimitSrc = sliceBetween('const LOGIN_MAX_FAILURES', 'const cookie = (req) =>');
const sessionSrc = sliceBetween('const LEGACY_SESSION_EXPIRY', 'const authenticatedSessions');
// const 箭头函数在 vm 顶层不会挂到 context 全局，显式导出
const exportLine = '\nglobalThis.__api = { loginLockState, nextFailureState, sessionTtlMs, sessionExpiryIso, sessionCookieMaxAge };';
const ctx = vm.createContext({ Date, Infinity });
vm.runInContext(rateLimitSrc + '\n' + sessionSrc + exportLine, ctx);
const { loginLockState, nextFailureState, sessionTtlMs, sessionExpiryIso, sessionCookieMaxAge } = ctx.__api;

(async () => {
  const now = Date.parse('2026-11-24T00:00:00Z');

  // ① 无记录=未锁定，计数 0
  const empty = loginLockState(null, now);
  assert.equal(empty.locked, false);
  assert.equal(empty.failures, 0);
  // ② 前 4 次失败只累加、不锁定
  for (let i = 1; i <= 4; i++) {
    const r = nextFailureState(i - 1, now);
    assert.equal(r.failures, i);
    assert.equal(r.lockedUntil, null);
  }
  // ③ 第 5 次失败触发 15 分钟锁定
  const fifth = nextFailureState(4, now);
  assert.equal(fifth.failures, 5);
  assert.ok(fifth.lockedUntil);
  const lockedRec = { failures: 5, locked_until: fifth.lockedUntil };
  assert.equal(loginLockState(lockedRec, now).locked, true);
  // ④ 锁定窗口过后自动解锁
  assert.equal(loginLockState(lockedRec, now + 16 * 60 * 1000).locked, false);

  // ⑤ 会话策略：默认 30 天，legacy 永久；cookie Max-Age 对应
  assert.equal(sessionTtlMs({}), 30 * 86400 * 1000);
  assert.equal(sessionTtlMs({ PERSISTENT_SESSION: 'true' }), Infinity);
  assert.equal(sessionCookieMaxAge({}), 30 * 86400);
  assert.equal(sessionCookieMaxAge({ PERSISTENT_SESSION: 'true' }), 34560000);
  // ⑥ 新登录过期时刻：默认 now+30d，legacy 9999
  const exp = sessionExpiryIso({}, now);
  assert.equal(Date.parse(exp), now + 30 * 86400 * 1000);
  assert.equal(sessionExpiryIso({ PERSISTENT_SESSION: 'true' }, now), '9999-12-31T23:59:59.999Z');

  console.log('PASS login rate-limit state machine and session policy');
})().catch(e => { console.error(e); process.exitCode = 1; });
