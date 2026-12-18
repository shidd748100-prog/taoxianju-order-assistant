'use strict';
const { randomBytes, createHash } = require('node:crypto');
const { verifyPin } = require('./pin');

const SESSION_TTL = 12 * 60 * 60 * 1000;
const loopback = ip => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
const digest = value => createHash('sha256').update(value, 'ascii').digest('hex');
const validVisitKey = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// Older WebKit pages using no-referrer send a literal "null" even to the shop.
// Restrict compatibility to the credential-free guest POST. The JSON body and
// custom visit header require preflight across origins. Do not enable CORS here.
function guestOrderWithHiddenOrigin(req, expected) {
  const h = req.headers;
  if (h.origin !== 'null' || req.method !== 'POST' || req.url !== '/api/orders') return false;
  if (h.cookie !== undefined || h.authorization !== undefined || h['proxy-authorization'] !== undefined) return false;
  if (h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'same-origin') return false;
  if (h['sec-fetch-mode'] !== undefined && h['sec-fetch-mode'] !== 'same-origin') return false;
  if (!validVisitKey(h['x-visit-key']) || !/^application\/json(?:\s*;|$)/i.test(h['content-type'] || '')) return false;
  if (h.referer !== undefined) {
    try { if (new URL(h.referer).origin !== expected) return false; }
    catch { return false; }
  }
  return true;
}

function createAuth(record, fail, closeStreams) {
  const demo = record === undefined;
  const sessions = new Map(), failures = new Map();
  let verifying = 0;

  function authenticated(key) {
    const expiry = sessions.get(key);
    if (expiry && expiry > Date.now()) return true;
    sessions.delete(key);
    return false;
  }
  function visit(req) {
    const value = req.headers['x-visit-key'];
    if (!validVisitKey(value)) {
      fail(401, 'VISIT_REQUIRED', '缺少有效的本次点单凭证，请重新打开点单页');
    }
    return digest(value);
  }
  function context(req) {
    const headers = req.headers;
    const ip = req.socket.remoteAddress;
    const host = (headers.host || '').toLowerCase();
    const proxy = Object.keys(headers).some(h => h === 'forwarded' || h.startsWith('x-forwarded-') || h === 'x-real-ip');
    const local = !proxy && loopback(ip) && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host);
    if (headers.origin !== undefined) {
      const expected = (req.socket.encrypted ? 'https://' : 'http://') + host;
      if (headers.origin !== expected && !guestOrderWithHiddenOrigin(req, expected)) {
        fail(403, 'BAD_ORIGIN', '请从本店页面提交');
      }
    }
    if (headers['sec-fetch-site'] === 'cross-site') fail(403, 'BAD_ORIGIN', '请从本店页面提交');
    const token = (headers.cookie || '').match(/(?:^|;\s*)txj_session=([a-f0-9]{40})(?:;|$)/)?.[1];
    // 顾客请求即使来自已登录的浏览器，也不能借用店主身份。
    const allowStaff = (!demo || local) && !Object.hasOwn(headers, 'x-visit-key');
    const key = allowStaff && token ? digest(token) : '';
    return { ip, local, demo: demo && local, allowStaff, session: authenticated(key) ? key : '' };
  }

  function revoke(session) {
    if (!session) return;
    sessions.delete(session);
    closeStreams(session);
  }
  function cookie(res, token) {
    const age = token ? SESSION_TTL / 1000 : 0;
    const flags = 'HttpOnly; SameSite=Strict; Path=/; Max-Age=' + age + (res.socket?.encrypted ? '; Secure' : '');
    res.setHeader('Set-Cookie', 'txj_session=' + token + '; ' + flags);
  }
  async function login(ctx, res, read) {
    if (!ctx.allowStaff) fail(403, 'LOCAL_ONLY', '请使用店内管理入口登录');
    const body = await read();
    const now = Date.now(), attempts = failures.get(ctx.ip);
    if (verifying >= 2 || (attempts && attempts.until > now && attempts.count >= 8)) {
      fail(429, 'TOO_MANY_ATTEMPTS', '尝试次数过多，请稍后再试');
    }
    const count = attempts && attempts.until > now ? attempts.count + 1 : 1;
    failures.set(ctx.ip, { count, until: now + 60000 });
    let accepted = false;
    verifying++;
    try {
      accepted = demo ? ctx.local && body.demo === true : await verifyPin(body.pin, record);
    } finally { verifying--; }
    if (!accepted) fail(401, 'INVALID_PIN', '店主管理码有误');
    failures.delete(ctx.ip);
    revoke(ctx.session);
    const token = randomBytes(20).toString('hex');
    sessions.set(digest(token), now + SESSION_TTL);
    cookie(res, token);
    return { loggedIn: true };
  }
  function logout(ctx, res) {
    if (!ctx.allowStaff) fail(403, 'STAFF_ONLY', '请使用店内管理入口退出');
    revoke(ctx.session);
    cookie(res, '');
    return { loggedIn:false };
  }
  function sweep() {
    const now = Date.now();
    for (const [key, expiry] of sessions) if (expiry <= now) revoke(key);
    for (const [ip, record] of failures) if (record.until <= now) failures.delete(ip);
  }
  return { context, visit, authenticated, login, logout, sweep };
}
module.exports = { createAuth, loopback };
