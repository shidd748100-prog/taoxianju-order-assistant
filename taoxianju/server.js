'use strict';

// Node.js 24+ 单进程门店服务，使用内置 SQLite。
if (Number(process.versions.node.split('.')[0]) < 24 || !require('node:module').isBuiltin('node:sqlite')) {
  throw new Error('需要包含 node:sqlite 的 Node.js 24 或更高版本，请更新 Node.js 后重试。');
}
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { createAuth, loopback } = require('./lib/auth');
const { createDomain } = require('./lib/domain');
const { createService } = require('./lib/service');
const { openStore } = require('./lib/storage');
const { validateSnapshot } = require('./lib/snapshot');
const { createPinRecord } = require('./lib/pin');

const PUBLIC = path.join(__dirname, 'public');
const domain = createDomain(() => randomBytes(20).toString('hex'));
const { validInt, plainObject, MAX_ENCODED_IMAGE, UPLOAD_URL, fail, bad } = domain;

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function readBody(req, menuEdit = false) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    fail(415, 'BAD_CONTENT_TYPE', '请使用 JSON 提交');
  }
  // 只有登录后的菜单保存允许额外携带一张图片。
  const limit = 65536 + (menuEdit ? MAX_ENCODED_IMAGE : 0);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) fail(413, 'BODY_TOO_LARGE', menuEdit ? '图片过大，请缩小至 2 MB 以内' : '内容过长');
    chunks.push(chunk);
  }
  let obj;
  try { obj = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { bad('提交内容格式有误'); }
  if (!plainObject(obj)) bad('提交内容格式有误');
  return obj;
}

function addresses(host, port, preferred) {
  const entries = [];
  if (!loopback(host)) {
    for (const [name, rows] of Object.entries(os.networkInterfaces())) {
      for (const { address, family, internal } of rows || []) {
        if (internal || family !== 'IPv4' || address.startsWith('169.254.')) continue;
        if (host !== '0.0.0.0' && host !== '::' && address !== host) continue;
        const rank = /virtual|vmware|wsl|docker|vEthernet|vbox|vpn|tun/i.test(name) ? 4 :
          /wi-?fi|wlan|无线/i.test(name) ? 0 :
          /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address) ? 1 : 2;
        entries.push({ address, rank });
      }
    }
    if (net.isIPv4(preferred || '')) entries.push({ address: preferred, rank: -1 });
  }
  const ips = [...new Set(entries.sort((a, b) => a.rank - b.rank).map(row => row.address))];
  return ips.map(ip => 'http://' + ip + ':' + port);
}

// 只允许产品用到的资源。误放在 public 中的备份、配置或数据文件也不发布。
const assets = new Set([
  '/index.html', '/customer.css', '/customer.js', '/assistant.js', '/logo.svg', '/theme.css', '/theme.js',
  '/demo.html', '/demo.css', '/demo.js', '/qr.html', '/qr.css', '/qr.js', '/vendor/qr.js',
  '/admin.html', '/kitchen.html', '/staff.css', '/staff.js', '/receipt.css', '/receipt.js',
  '/new-order.wav', ...domain.initialData().menu.map(item => item.image)
]);
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.wav': 'audio/wav'
};
function serveFile(req, res, name) {
  if (name === '/') name = '/index.html';
  if (/^\/(demo|admin|kitchen|qr)\/?$/.test(name)) name = name.replace(/\/$/, '') + '.html';
  if (!assets.has(name)) fail(404, 'NOT_FOUND', '页面不存在');
  const file = path.join(PUBLIC, name);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.nlink !== 1 ||
      path.relative(fs.realpathSync(PUBLIC), fs.realpathSync(file)) !== path.normalize(name.slice(1))) {
    fail(404, 'NOT_FOUND', '页面不存在');
  }
  const type = contentTypes[path.extname(name)];
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': type.startsWith('image/') ? 'private, max-age=3600' : 'no-cache',
    'Content-Length': info.size
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function openDatabase(directory = process.env.DATA_DIR || path.join(__dirname, 'data')) {
  return openStore(directory, {
    publicDir:PUBLIC, initialData:domain.initialData, tableState:domain.tableState,
    decodeImageData:domain.decodeImageData, fail, validateSnapshot
  });
}

function createServer(options = {}) {
  const clients = new Set();
  const store = openDatabase(options.directory);
  // 兼容旧启动方式的一次性初始化。已有的本地校验值绝不被启动参数覆盖。
  if (!store.data.adminAuth && (options.pin ?? process.env.ADMIN_PIN)) {
    store.save({ ...store.data, adminAuth:createPinRecord(options.pin ?? process.env.ADMIN_PIN) });
  }
  if (options.pin === undefined) delete process.env.ADMIN_PIN;
  const auth = createAuth(store.data.adminAuth, fail, closeStreams);
  const service = createService(store, domain, {
    authenticated:auth.authenticated, publishOrder,
    publishTables: () => { for (const c of clients) emit(c, 'tables-changed', {}); },
    publishMenu: snapshot => { for (const c of clients) emit(c, 'menu', snapshot); }
  });

  function emit(client, event, data) {
    if (client.res.destroyed || client.res.writableLength > 1024 * 1024) {
      client.res.destroy();
      clients.delete(client);
      return;
    }
    client.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }
  function endStream(c) {
    clients.delete(c);
    emit(c, 'logout', {});
    c.res.end();
  }
  function closeStreams(session) {
    for (const c of clients) if (c.session === session) endStream(c);
  }
  function publishOrder(order) {
    for (const c of clients) {
      if (c.session) {
        if (!auth.authenticated(c.session)) endStream(c);
        else if (c.kitchen) emit(c, 'order', { order });
      } else if (c.id === order.id) emit(c, 'order-changed', {});
    }
  }
  function stream(res, scope) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
      'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'
    });
    res.write('retry: 1500\n\n');
    const client = { res, ...scope };
    clients.add(client);
    res.on('close', () => clients.delete(client));
    emit(client, 'menu', service.menu());
  }
  const heartbeat = setInterval(() => {
    auth.sweep();
    for (const c of clients) {
      if (c.session && !auth.authenticated(c.session)) endStream(c);
      else c.res.write(': ping\n\n');
    }
  }, 15000);
  heartbeat.unref();

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:", "media-src 'self'", "connect-src 'self'",
      "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'self'"
    ].join('; '));
    if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) bad('页面地址有误');
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    const method = req.method;
    if (!route.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(method)) fail(405, 'METHOD', '请求方式不支持');
      if (UPLOAD_URL.test(route)) {
        if (!service.canViewPhoto(route, auth.context(req).session)) fail(404, 'NOT_FOUND', '该图片不存在');
        return store.serveImage(req, res, route);
      }
      return serveFile(req, res, route);
    }
    const ctx = auth.context(req);
    const read = large => readBody(req, large);
    const visit = () => auth.visit(req);
    if (method === 'GET' && route === '/api/info') {
      const port = server.address().port;
      const urls = ctx.local ? addresses(server.address().address, port, process.env.LAN_IP) : [];
      return json(res, {
        demo:ctx.demo, loggedIn:!!ctx.session, port, url:urls[0] || '', urls,
        ...(ctx.local ? {storage:'sqlite'} : {})
      });
    }
    if (method === 'POST' && route === '/api/login') return json(res, await auth.login(ctx, res, read));
    if (method === 'POST' && route === '/api/logout') return json(res, auth.logout(ctx, res));

    // 顾客流不继承同一浏览器里的后台权限。订阅订单与查订单使用相同的归属校验。
    if (method === 'GET' && route === '/api/events') {
      const id = url.searchParams.get('id');
      if (id && id !== 'menu') service.ownedOrder(id, visit());
      return stream(res, { id:id || null });
    }
    if (method === 'GET' && route === '/api/admin/events') {
      service.requireStaff(ctx.session);
      if (url.searchParams.has('id')) bad('请使用顾客端的进度入口');
      return stream(res, { session:ctx.session, kitchen:url.searchParams.get('scope') !== 'menu' });
    }
    const { data, status } = await service.dispatch({ method, route, read, visit, session:ctx.session });
    return json(res, data, status);
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) return res.destroy();
      if (error.status && error.data) return json(res, error.data, error.status);
      console.error('请求处理失败', error.code || 'INTERNAL_ERROR');
      json(res, { code: 'SERVER_ERROR', error: '服务暂时不可用，请稍后重试' }, 500);
    });
  });
  server.on('close', () => clearInterval(heartbeat));
  return server;
}

if (require.main === module) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3080);
  if (!validInt(port, 1, 65535)) throw new Error('PORT 需为 1 至 65535 之间的整数');
  const app = createServer();
  app.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? '端口已被占用，请检查已有服务或更改 PORT' : error.message);
    process.exitCode = 1;
  });
  app.listen(port, host, () => {
    console.log('陶仙居鱼籽炸酱面');
    console.log('本机演示  http://127.0.0.1:' + port + '/demo');
    for (const url of addresses(app.address().address, port, process.env.LAN_IP)) {
      console.log('同网点餐  ' + url + '/');
    }
    console.log('未设置管理码时，仅运行服务的电脑可进入后台。');
    console.log('按 Ctrl+C 关闭服务');
  });
}
module.exports = { createServer, openDatabase };
