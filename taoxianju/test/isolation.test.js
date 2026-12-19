'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const { createDomain } = require('../lib/domain');
const { createService } = require('../lib/service');
const { validateSnapshot } = require('../lib/snapshot');

const input = () => ({
  requestId:randomBytes(16).toString('hex'), mode:'dinein', table:'01',
  items:[{ id:'roe', qty:1, price:2600 }]
});
const guest = () => ({ 'X-Visit-Key': randomBytes(32).toString('hex') });

async function fixture(t, pin = String(randomBytes(4).readUInt32BE()).padStart(10,'0')) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'txj-isolation-'));
  const app = createServer({ directory, pin });
  t.after(async () => {
    const closed = once(app, 'close');
    app.close();
    app.closeAllConnections();
    await closed;
    fs.unlinkSync(path.join(directory, 'store.sqlite'));
    fs.unlinkSync(path.join(directory, 'store.sqlite.ready'));
    fs.rmdirSync(directory);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const url = 'http://127.0.0.1:' + app.address().port;
  async function call(route, expected, headers = {}, body, method = body ? 'POST' : 'GET') {
    const res = await fetch(url + route, {
      method, headers:{ 'Content-Type':'application/json', ...headers },
      body:JSON.stringify(body), signal:AbortSignal.timeout(4000)
    });
    assert.equal(res.status, expected, route);
    if (route.startsWith('/api/')) assert.match(res.headers.get('cache-control'), /no-store/);
    return res;
  }
  async function login(headers = {}) {
    const res = await call('/api/login', 200, headers, pin ? {pin} : {demo:true});
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    return { Cookie:cookie.split(';')[0] };
  }
  return { call, login, url };
}

// Node fetch sets Sec-Fetch-Mode. Use HTTP directly to cover old WebViews
// which send neither Fetch Metadata nor a Referer on a LAN.
async function webViewPost(url, route, headers, payload) {
  const body = JSON.stringify(payload);
  const res = await new Promise((resolve,reject) => {
    const req = http.request(url+route, {
      method:'POST', headers:{'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body), ...headers},
      signal:AbortSignal.timeout(4000)
    },resolve);
    req.on('error',reject);
    req.end(body);
  });
  const bytes = [];
  for await (const chunk of res) bytes.push(chunk);
  assert.equal(res.headers['access-control-allow-origin'],undefined);
  return { status:res.statusCode, ...JSON.parse(Buffer.concat(bytes).toString('utf8')) };
}

test('01 桌微信内的两碗面合计 46 元，正常来源和旧 WebKit 隐藏来源均可提交，重试不重单', async t => {
  const { call, login, url } = await fixture(t,'');
  const page = await call('/?table=01',200);
  assert.equal(page.headers.get('referrer-policy'),'same-origin');
  assert.doesNotMatch(await page.text(),/name="referrer" content="no-referrer"/);
  const staff = await login();
  for (const origin of [url, 'null']) {
    const headers = { Origin:origin, ...guest() };
    const payload = { ...input(), sourceTable:'01', items:[
      { id:'classic', price:1800, qty:1 }, { id:'beef', price:2800, qty:1 }
    ] };
    const result = await webViewPost(url,'/api/orders',headers,payload);
    assert.equal(result.status,201);
    assert.equal(result.order.table,'01');
    assert.equal(result.order.total,4600);
    const again = await webViewPost(url,'/api/orders',headers,payload);
    assert.equal(again.status,200);
    assert.deepEqual(again.order,result.order);
    await call('/api/orders/'+result.order.id,404,guest());
  }
  const list = await (await call('/api/admin/orders',200,staff)).json();
  assert.deepEqual(list.orders.map(o=>o.total),[4600,4600]);
});

test('隐藏来源仅兼容无登录凭证的顾客点单，拒绝跨站、后台、错误内容类型及缺少访问凭证的请求', async t => {
  const { call, login, url } = await fixture(t,'');
  const staff = await login();
  const hidden = {Origin:'null', ...guest()};
  for (const headers of [
    {Origin:'null'}, {...hidden,Origin:'https://example.invalid'},
    {...hidden,Referer:'https://example.invalid/'}, {...hidden,'Sec-Fetch-Site':'cross-site'},
    {...hidden,'Sec-Fetch-Mode':'navigate'}, {...hidden,'Content-Type':'text/plain'},
    {...hidden,...staff}, {...hidden,'X-Visit-Key':'invalid'}
  ]) {
    const r = await webViewPost(url,'/api/orders',headers,input());
    assert.equal(r.status,403);
    assert.equal(r.code,'BAD_ORIGIN');
  }
  for (const path of ['/api/login','/api/logout','/api/admin/tables','/api/admin/menu']) {
    const r = await webViewPost(url,path,{Origin:'null',...staff},{demo:true});
    assert.equal(r.status,403);
  }
  const preflight = await call('/api/orders',403,{
    Origin:'null','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type,x-visit-key'
  },undefined,'OPTIONS');
  assert.equal(preflight.headers.has('access-control-allow-origin'),false);
  const list = await (await call('/api/admin/orders',200,staff)).json();
  assert.deepEqual(list.orders,[]);
});

test('重新登录轮换会话，退出终止后台订阅，顾客凭证与后台会话不能混用', async t => {
  const { call, login } = await fixture(t);
  const first = await login();
  const staff = await login(first);
  assert.notEqual(first.Cookie, staff.Cookie);
  await call('/api/admin/orders', 401, first);
  await call('/api/admin/menu', 401, {...guest(), ...staff});
  await call('/api/admin/events', 401, {...guest(), ...staff});
  await call('/api/orders', 401, staff, input());
  const stream = await call('/api/admin/events', 200, staff);
  await call('/api/logout', 200, staff, {});
  const events = await stream.text();
  assert.match(events, /event: logout/);
  await call('/api/admin/orders', 401, staff);
  await call('/api/admin/menu/roe', 401, staff, {price:1}, 'PATCH');
  await call('/api/admin/events', 401, staff);
});

test('已登录浏览器打开公共流也只收菜单，无法在公共流订阅店内新单', async t => {
  const { call, login } = await fixture(t);
  const staff = await login();
  const publicFeed = await call('/api/events', 200, staff);
  const menuFeed = await call('/api/admin/events?scope=menu', 200, staff);
  await call('/api/orders', 201, guest(), input());
  await call('/api/admin/menu/roe', 200, staff, {price:1234}, 'PATCH');
  for (const feed of [publicFeed, menuFeed]) {
    const reader = feed.body.getReader();
    let data = '';
    while (!data.includes('"version":2')) {
      const {value, done} = await reader.read();
      assert(!done);
      data += Buffer.from(value).toString();
    }
    await reader.cancel();
    assert.doesNotMatch(data, /event: order|A001|visitHash|requestId/);
  }
});

test('本机演示登录拒绝代理请求和跨站请求，管理码不出现在接口返回中', async t => {
  const { call } = await fixture(t, '');
  const forwarded = { 'X-Forwarded-For':'192.0.2.5' };
  const info = await (await call('/api/info', 200, forwarded)).json();
  assert.equal(info.demo,false);
  assert.deepEqual(info.urls,[]);
  await call('/api/login', 403, forwarded, { demo:true });
  await call('/api/login', 403, {Origin:'https://example.invalid'}, { demo:true });
  await call('/api/login', 403, {'Sec-Fetch-Site':'cross-site'}, { demo:true });
  await call('/api/login', 401, {}, {pin:['invalid']});
  assert.doesNotMatch(JSON.stringify(info), /adminAuth|ADMIN_PIN|session/);
  for (const resource of ['/lib/domain.js','/lib/storage.js','/lib/sqlite.js','/lib/auth.js','/data/store.json','/store.json','/data/store.sqlite','/data/store.sqlite.ready','/test/isolation.test.js']) {
    await call(resource,404);
  }
  const home = await call('/',200);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
});

test('菜单、订单、菜品行及进度的内部字段均不会返回给浏览器', () => {
  const domain = createDomain(() => randomBytes(20).toString('hex'));
  const store = { data:domain.initialData(), save(data) { this.data = data; } };
  const {entry} = domain.placeOrder(store, input(), 'a'.repeat(64));
  const internal = 'PRIVATE_COLUMN';
  for (const row of [store.data.menu[0], entry, entry.items[0], entry.history[0]]) row.internal = internal;
  for (const result of [domain.publicMenu(store), domain.publicMenu(store,true), domain.publicOrder(entry)]) {
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COLUMN|visitHash|requestId/);
  }
  domain.publicMenu(store).items[0].tags.push(internal);
  assert(!store.data.menu[0].tags.includes(internal));
  const view = domain.publicOrder(entry);
  view.items[0].qty = 90;
  assert.equal(entry.items[0].qty,1);
});

test('读取写请求期间会话被撤销时，不保存菜单、照片或订单状态，也不发通知', async () => {
  const domain = createDomain(() => randomBytes(20).toString('hex'));
  const store = { data:domain.initialData(), save(data) { this.data = data; } };
  const {entry} = domain.placeOrder(store, input(), 'b'.repeat(64));
  const snapshot = JSON.stringify(store.data);
  const unexpected = () => assert.fail('不应在登出后写入或发送消息');
  store.save = store.saveImage = unexpected;
  let active;
  const api = createService(store, domain, {
    authenticated:()=>active, publishOrder:unexpected, publishMenu:unexpected, publishTables:unexpected
  });
  for (const route of ['/api/admin/menu/roe', '/api/admin/orders/'+entry.id, '/api/admin/tables/01']) {
    active = true;
    await assert.rejects(api.dispatch({
      route, method:'PATCH', session:'prior',
      read:async () => { active = false; return {price:1, imageData:'invalid', status:'preparing'}; }
    }), {status:401});
  }
  assert.equal(JSON.stringify(store.data), snapshot);
});

test('启动拒绝金额不一致、状态异常、重复订单和损坏的访问摘要，兼容无凭证旧订单', () => {
  const domain = createDomain(() => randomBytes(20).toString('hex'));
  const store = { data:domain.initialData(), save(data) { this.data = data; } };
  const {entry} = domain.placeOrder(store, input(), 'c'.repeat(64));
  validateSnapshot(store.data);
  for (const change of [{total:10},{status:'done'},{history:[]},{items:[]},{visitHash:'invalid'}]) {
    assert.throws(()=>validateSnapshot({...store.data, orders:[{...entry,...change}]}), /校验失败/);
  }
  assert.throws(()=>validateSnapshot({...store.data, orders:[entry,entry]}), /校验失败/);
  delete entry.visitHash;
  validateSnapshot(store.data);
});
