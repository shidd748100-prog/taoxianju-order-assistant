'use strict';
// 运行 node --test test/service.test.js。使用临时目录与本机随机端口，不影响演示数据。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createServer, openDatabase } = require('../server');

async function open(t) {
  const directory = fs.mkdtempSync(path.join(__dirname, 'run-'));
  const visitKey = randomBytes(32).toString('hex');
  let app, base, cookie = '';
  const stop = async () => {
    if (!app?.listening) return;
    const closed = once(app, 'close');
    app.close();
    app.closeAllConnections();
    await closed;
  };
  t.after(async () => {
    await stop();
    const uploads = path.join(directory, 'uploads');
    if (fs.existsSync(uploads)) {
      for (const name of fs.readdirSync(uploads)) {
        assert.match(name, /^uploads-[0-9a-f]{64}\.jpg$/);
        fs.unlinkSync(path.join(uploads, name));
      }
      fs.rmdirSync(uploads);
    }
    for (const name of ['store.sqlite','store.sqlite.ready','store.json']) {
      const file = path.join(directory, name);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(directory);
  });
  const restart = async () => {
    await stop();
    cookie = '';
    app = createServer({ directory, pin: '' });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    base = 'http://127.0.0.1:' + app.address().port;
  };
  await restart();
  async function api(endpoint, method = 'GET', payload, expected = 200, anonymous = false, visit = visitKey) {
    const headers = { 'Content-Type': 'application/json' };
    if (cookie && !anonymous) headers.Cookie = cookie;
    if (visit !== null && /^orders(?:$|[/?])/.test(endpoint)) headers['X-Visit-Key'] = visit;
    const response = await fetch(base + '/api/' + endpoint, {
      method, headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000)
    });
    const data = await response.json();
    assert.equal(response.status, expected, endpoint + ' ' + JSON.stringify(data));
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return data;
  }
  const login = () => api('login', 'POST', { demo: true });
  const submit = (fields = {}, expected = 201, visit = visitKey) => api('orders', 'POST', {
    mode: 'dinein', table: '01', note: '少葱', requestId: 'unique-test-id',
    items: [{ id: 'roe', price: 2600, qty: 2 }, { id: 'plum', price: 600, qty: 1 }],
    ...fields
  }, expected, true, visit);
  async function stream(scope, asStaff = scope === undefined, visit = visitKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    t.after(() => { clearTimeout(timer); controller.abort(); });
    const endpoint = scope === undefined && asStaff ? '/api/admin/events' : '/api/events';
    const headers = cookie && asStaff ? { Cookie: cookie } : {};
    if (scope && scope !== 'menu' && visit) headers['X-Visit-Key'] = visit;
    const response = await fetch(base + endpoint + (scope === undefined ? '' : '?id=' + encodeURIComponent(scope)), {
      headers,
      signal: controller.signal
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    async function next(eventName) {
      while (true) {
        const end = pending.indexOf('\n\n');
        if (end === -1) {
          const { value, done } = await reader.read();
          assert.equal(done, false, '事件流提前关闭');
          pending += decoder.decode(value, { stream: true });
          continue;
        }
        const msg = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (!msg.startsWith('event: ')) continue;
        const [event, data] = msg.split('\n');
        assert.equal(event, 'event: ' + eventName);
        return JSON.parse(data.slice(6));
      }
    }
    await next('menu');
    return next;
  }
  return { api, login, submit, stream, restart, stop, get base() { return base; }, directory, visitKey };
}

test('公开菜单与店主管理权限隔离，登出立即失效', async t => {
  const { api, login, base } = await open(t);
  const info = await api('info');
  assert.equal(info.demo, true);
  assert.deepEqual(info.urls, []);
  assert.equal(info.loggedIn, false);
  const menu = await api('menu');
  assert.equal(menu.items.length, 9);
  assert.ok(menu.items.every(d => d.active && !d.soldOut && Number.isInteger(d.price)));
  assert.equal((await api('admin/orders', 'GET', undefined, 401)).code, 'AUTH_REQUIRED');
  await api('admin/menu/roe', 'PATCH', { price: 1 }, 401);
  await api('login', 'POST', { pin: '0000' }, 401);
  await login();
  assert.equal((await api('info')).loggedIn, true);
  assert.equal((await api('admin/menu')).items.length, 9);
  await api('logout', 'POST');
  await api('admin/menu', 'GET', undefined, 401);
  for (const url of ['/data/store.json', '/data/store.sqlite', '/store.sqlite', '/server.js', '/test/service.test.js']) {
    assert.equal((await fetch(base + url)).status, 404);
  }
});

test('点单按菜单单价精确到分，后厨即时收单，顾客收到逐步出餐消息', async t => {
  const { api, login, submit, stream } = await open(t);
  await login();
  const kitchen = await stream();
  const bystander = await stream(undefined, false);
  const start = performance.now();
  const { order } = await submit({ total: 1 });
  const received = await kitchen('order');
  const elapsed = performance.now() - start;
  t.diagnostic('回环网络中从发起提交至收到后厨消息耗时 ' + elapsed.toFixed(1) + ' ms');
  assert.deepEqual(received.order, order);
  assert.equal(order.total, 5800);
  assert.equal(order.number, 'A001');
  assert.equal(order.table, '01');
  assert.equal(order.note, '少葱');
  assert.equal(order.items[0].name, '鱼籽炸酱面');
  assert.ok(!Object.hasOwn(order, 'requestId'));
  assert.ok(!Object.hasOwn(order, 'visitHash'));
  const customer = await stream(order.id);
  assert.deepEqual((await api('orders/' + order.id, 'GET', undefined, 200, true)).order, order);
  const path = 'admin/orders/' + order.id;
  await api(path, 'PATCH', { status: 'done' }, 409);
  await api(path, 'PATCH', { status: 'preparing' }, 401, true);
  await submit({ requestId: 'some-other-id' });
  await kitchen('order');
  for (const status of ['preparing', 'ready', 'done']) {
    const update = await api(path, 'PATCH', { status });
    assert.equal((await kitchen('order')).order.status, status);
    assert.deepEqual(await customer('order-changed'), {});
    assert.deepEqual(await api('orders/' + order.id, 'GET', undefined, 200, true), update);
    assert.deepEqual(await api(path, 'PATCH', { status }), update);
  }
  const final = await api('orders/' + order.id, 'GET', undefined, 200, true);
  assert.deepEqual(final.order.history.map(step => step.status), ['new', 'preparing', 'ready', 'done']);
  await api('admin/menu/roe', 'PATCH', { price: 2599 });
  // 无登录、无订单令牌的顾客流中，两个订单均不可见。
  assert.equal((await bystander('menu')).items[0].price, 2599);
});

test('顾客凭证只从请求头读取，绑定订单及重试，店主登录态不可代替凭证', async t => {
  const { api, submit, login, directory, visitKey, restart } = await open(t);
  const otherKey = randomBytes(32).toString('hex');
  const missing = [null, '', 'a'.repeat(63), 'b'.repeat(65), 'F'.repeat(64), 'g'.repeat(64)];
  for (const invalid of missing) {
    assert.equal((await submit({ visitKey }, 401, invalid)).code, 'VISIT_REQUIRED');
  }
  const { order } = await submit();
  const pathToOrder = 'orders/' + order.id;
  const raw = fs.readFileSync(path.join(directory, 'store.sqlite'));
  assert.equal(raw.includes(visitKey), false);
  const visitHash = createHash('sha256').update(visitKey, 'ascii').digest('hex');
  assert.equal(openDatabase(directory).data.orders[0].visitHash, visitHash);
  await login();
  for (const invalid of missing) {
    assert.equal((await api(pathToOrder, 'GET', undefined, 401, false, invalid)).code, 'VISIT_REQUIRED');
  }
  await api(pathToOrder + '?visitKey=' + visitKey, 'GET', undefined, 401, false, null);
  await api('orders', 'POST', { visitKey }, 401, false, null);
  const denied = await api(pathToOrder, 'GET', undefined, 404, false, otherKey);
  const absent = await api('orders/unknown', 'GET', undefined, 404, true, otherKey);
  assert.deepEqual(denied, absent);
  await api(pathToOrder, 'GET', undefined, 404, true, visitHash);
  assert.equal((await submit({}, 409, otherKey)).code, 'DUPLICATE_REQUEST');
  assert.deepEqual((await submit({}, 200)).order, order);
  const second = await submit({ requestId:'another-guest' }, 201, otherKey);
  await api('orders/' + second.order.id, 'GET', undefined, 404, true);
  assert.deepEqual(await api('orders/' + second.order.id, 'GET', undefined, 200, true, otherKey), second);
  const list = await api('admin/orders');
  assert.deepEqual(list.orders, [second.order, order]);
  for (const visible of [list, second, order, denied, await api('admin/' + pathToOrder,'PATCH',{status:'done'},409)]) {
    assert.doesNotMatch(JSON.stringify(visible), /requestId|visitHash|visitKey/);
    assert.equal(JSON.stringify(visible).includes(visitHash), false);
  }
  await restart();
  assert.deepEqual((await api(pathToOrder)).order, order);
  await api(pathToOrder, 'GET', undefined, 404, true, otherKey);
});

test('旧订单未绑定顾客凭证，保留在后台，不能由新顾客认领', async t => {
  const { api, submit, login, stop, restart, directory } = await open(t);
  const { order } = await submit();
  await stop();
  const file = path.join(directory, 'store.json');
  const legacy = structuredClone(openDatabase(directory).data);
  delete legacy.orders[0].visitHash;
  // 在专用临时目录还原旧版店铺，验证首次升级及随后的写入。
  for (const name of ['store.sqlite','store.sqlite.ready']) fs.unlinkSync(path.join(directory,name));
  fs.writeFileSync(file, JSON.stringify(legacy));
  await restart();
  await login();
  assert.deepEqual((await api('admin/orders')).orders, [order]);
  await api('orders/' + order.id, 'GET', undefined, 404);
  await submit({}, 409);
  await api('admin/orders/' + order.id, 'PATCH', {status:'preparing'});
  await api('orders/' + order.id, 'GET', undefined, 404, true);
  assert.equal(fs.readFileSync(file,'utf8'), JSON.stringify(legacy));
  const updated = openDatabase(directory).data;
  assert.equal(updated.orders.length, 1);
  assert.equal(updated.orders[0].status, 'preparing');
  assert.equal(Object.hasOwn(updated.orders[0], 'visitHash'), false);
});

test('顾客订阅必须核对归属，后台会话不能换取他人的订单提醒', async t => {
  const { api, submit, login, stream, base } = await open(t);
  await api('admin/events', 'GET', undefined, 401);
  await login();
  const { order } = await submit();
  await api('events?id=' + order.id, 'GET', undefined, 401);
  await api('admin/events?id=' + order.id, 'GET', undefined, 400);
  const headers = { 'X-Visit-Key': randomBytes(32).toString('hex') };
  for (const id of [order.id, 'unknown']) {
    const denied = await fetch(base + '/api/events?id=' + id, {headers, signal:AbortSignal.timeout(2000)});
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), {code:'NOT_FOUND', error:'找不到该订单'});
  }
  const observers = await Promise.all([
    stream('menu', true), stream('', true), stream(undefined, false)
  ]);
  const watchers = await Promise.all([stream(order.id), stream(order.id, true)]);
  const all = [...observers, ...watchers];
  await api('admin/menu/roe', 'PATCH', { price: 2555 });
  for (const next of all) assert.equal((await next('menu')).version, 2);
  await api('admin/orders/' + order.id,'PATCH',{status:'preparing'});
  for (const next of watchers) assert.deepEqual(await next('order-changed'), {});
  await api('admin/menu/roe', 'PATCH', { price: 2600 });
  for (const next of all) assert.equal((await next('menu')).version, 3);
});

test('即时改价、售罄与下架对旧购物袋生效，已提交金额不受影响', async t => {
  const { api, login, submit, stream } = await open(t);
  await login();
  const changes = await stream('');
  const { order } = await submit();
  const updated = await api('admin/menu/roe', 'PATCH', { price: 2759, version: 1 });
  assert.equal(updated.version, 2);
  assert.equal((await changes('menu')).items[0].price, 2759);
  assert.equal((await submit({ requestId: 'old-price' }, 409)).code, 'PRICE_CHANGED');
  assert.equal((await api('admin/menu/roe', 'PATCH', { soldOut: true, version: 1 }, 409)).code, 'VERSION_CONFLICT');
  const exact = await submit({
    requestId: 'new-price', mode: 'takeout', items: [{ id: 'roe', price: 2759, qty: 3 }]
  });
  assert.equal(exact.order.total, 8277);
  assert.equal(exact.order.table, '');
  await api('admin/menu/roe', 'PATCH', { soldOut: true });
  assert.equal((await changes('menu')).items[0].soldOut, true);
  assert.equal((await submit({ requestId: 'sold-out' }, 409)).code, 'SOLD_OUT');
  await api('admin/menu/roe', 'PATCH', { active: false });
  assert.equal((await changes('menu')).items.length, 8);
  assert.equal((await submit({ requestId: 'unlisted' }, 409)).code, 'UNAVAILABLE');
  assert.deepEqual((await api('orders/' + order.id)).order, order);
  assert.deepEqual((await submit({}, 200)).order, order);
  assert.equal((await api('admin/orders')).orders.length, 2);
});

test('重复提交不重复制作，重启后订单、状态和菜单仍可读', async t => {
  const { api, login, submit, restart } = await open(t);
  const { order } = await submit();
  const repeats = await Promise.all(Array.from({ length: 6 }, () => submit({}, 200)));
  assert.ok(repeats.every(r => r.order.id === order.id));
  assert.equal((await submit({ note: '多葱' }, 409)).code, 'DUPLICATE_REQUEST');
  await login();
  await api('admin/orders/' + order.id, 'PATCH', { status: 'preparing' });
  await api('admin/menu/roe', 'PATCH', { soldOut: true });
  await restart();
  assert.equal((await api('menu')).items[0].soldOut, true);
  assert.equal((await submit({}, 200)).order.status, 'preparing');
  await login();
  assert.equal((await api('admin/orders')).orders.length, 1);
});

test('菜单新增、重新上架与输入检查，拒绝非法数量、价格和无效状态', async t => {
  const { api, login, submit } = await open(t);
  await login();
  const dish = { name: '葱油拌面', price: 1288, category: '招牌面', active: false };
  const { item } = await api('admin/menu', 'POST', dish, 201);
  assert.equal((await api('menu')).items.length, 9);
  await api('admin/menu', 'POST', dish, 400);
  await api('admin/menu/' + item.id, 'PATCH', { active: true });
  assert.equal((await api('menu')).items.length, 10);
  for (const change of [{ price: 0 }, { price: 0.11 }, { price: '100' }, { active: 'true' },
    { image: '../data/store.json' }, { name: '' }, { description: '\u6700\u6b63\u5b97' }]) {
    await api('admin/menu/' + item.id, 'PATCH', change, 400);
  }
  const line = { id: item.id, price: 1288, qty: 1 };
  for (const items of [[], [line, line], [{ ...line, qty: 0 }], [{ ...line, qty: 1.1 }],
    [{ ...line, price: 1288.01 }], [{ ...line, qty: 100 }]]) {
    await submit({ items }, 400);
  }
  await submit({ mode: 'delivery' }, 400);
  await submit({ table: '' }, 400);
  await submit({ note: '字'.repeat(121) }, 400);
  assert.equal((await api('admin/orders')).orders.length, 0);
  assert.equal((await submit({ items: [line] })).order.total, 1288);
});

// 两份浏览器 Canvas 产生的 40×30 测试色块，省略非必要的 ICC 配置段。
const jpegPrefix = 'data:image/jpeg;base64,';
const sampleA = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCAAeACgDASIAAhEBAxEB/8QAGQABAAIDAAAAAAAAAAAAAAAAAAUHBAYI/8QALhAAAQEGAwMNAAAAAAAAAAAAAAECAwQFBhESExQHFaQWFxghMTZBVWZ1s9Lj/8QAFwEAAwEAAAAAAAAAAAAAAAAAAAMFB//EAB8RAAICAQQDAAAAAAAAAAAAAAABAgMEBSFB0RExYf/aAAwDAQACEQMRAD8A1Gmtl9IzCnJVGRMozH8RBuXrxvUPUxNNMIqrZGrJ1r4ElzR0V5LxT77kxRvdCR+3w/xskwZlfn5SsklbL2+X2SJWz8vdnIAANNK4AAAWpJtuO6ZRAy7k/m6SHduMzWYceFlGb2wLa9uwzOkF6b478ynwSZaHhSbk4bv6+xDx63wAAVh4AAAf/9k=';
const sampleB = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCAAeACgDASIAAhEBAxEB/8QAGQABAAIDAAAAAAAAAAAAAAAAAAUHBAYI/8QAKxAAAQEGBAMJAAAAAAAAAAAAAAECAwQFBhEHEhMUFRekITE2VWZ0s9Lj/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAQG/8QAHhEAAgEDBQAAAAAAAAAAAAAAAAECAwQFETFRodH/2gAMAwEAAhEDEQA/ANLpzDOk4+npXFxMq1H7+EcvXje4epmaaYRVWyNWTtUkeVFG+T9S++5L0h4TknsIf42SXMVVuq6m0pvflg5JABtQAAAWhJ8bOFSmCl/AdXaw7txqbvLnysoze2RbXt3GXz79Odb+ZUgIHjLZvVx7foAALwAAAf/Z';

test('新增和编辑菜品上传照片，前端只接收图片地址，去重并保留历史文件', async t => {
  const env = await open(t);
  const { api, login, stream, directory } = env;
  const images = path.join(directory, 'uploads');
  await login();
  const menuEvents = await stream('');
  const added = await api('admin/menu', 'POST', {
    name: '番茄鸡蛋面', price: 1980, category: '招牌面', version: 1, imageData: jpegPrefix + sampleA
  }, 201);
  const url = added.item.image;
  assert.match(url, /^\/images\/uploads-[0-9a-f]{64}\.jpg$/);
  assert.equal(added.version, 2);
  assert.equal((await menuEvents('menu')).items.at(-1).image, url);
  assert.equal(JSON.stringify(added).includes('imageData'), false);
  const patch = 'admin/menu/' + added.item.id;
  assert.equal((await api(patch,'PATCH',{ price: 1800 })).item.image, url);
  assert.equal((await api(patch,'PATCH',{ imageData: jpegPrefix + sampleA })).item.image, url);
  assert.equal(fs.readdirSync(images).length, 1);
  const { item } = await api(patch,'PATCH',{ imageData: jpegPrefix + sampleB, version: 4 });
  assert.notEqual(item.image, url);
  assert.equal(fs.readdirSync(images).length, 2);
  assert.equal((await api('admin/menu/roe','PATCH',{ image: url })).item.image, url);
  assert.equal((await api('admin/menu/roe','PATCH',{ image: '/images/roe.webp' })).item.image, '/images/roe.webp');
  assert.equal(fs.readFileSync(path.join(directory, 'store.sqlite')).includes(jpegPrefix), false);
  await env.restart();
  assert.equal((await api('menu')).items.at(-1).image, item.image);
  // 换图后老文件保留用于恢复，但不再经网页发布。
  assert.equal((await fetch(env.base + url)).status, 404);
  const photo = await fetch(env.base + item.image);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.equal(photo.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(photo.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.match(photo.headers.get('cache-control'), /no-store/);
  assert.match(photo.headers.get('content-security-policy'), /default-src 'none'/);
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), Buffer.from(sampleB, 'base64'));
  const head = await fetch(env.base + item.image, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(Number(head.headers.get('content-length')), Buffer.from(sampleB,'base64').length);
  assert.equal((await fetch(env.base + '/data/uploads/' + path.basename(url))).status, 404);
  await login();
  await api(patch,'PATCH',{ active:false });
  assert.equal((await fetch(env.base + item.image)).status, 404);
  await api(patch,'PATCH',{ image:url, active:true });
  assert.deepEqual(Buffer.from(await (await fetch(env.base+url)).arrayBuffer()), Buffer.from(sampleA,'base64'));
});

test('鉴权、版本和菜单字段通过后才写照片，拒绝伪造、超限、截断及冲突上传', async t => {
  const { api, login, directory, base } = await open(t);
  const patch = 'admin/menu/roe';
  const imageData = jpegPrefix + sampleA;
  const raw = Buffer.from(sampleA,'base64');
  const asPhoto = bytes => jpegPrefix + bytes.toString('base64');
  const dimensions = Buffer.from(raw);
  const sof = dimensions.indexOf(Buffer.from([255,192]));
  assert.ok(sof > 0);
  dimensions.writeUInt16BE(2049, sof + 5);
  const missing = '/images/uploads-' + 'a'.repeat(64) + '.jpg';
  await api(patch,'PATCH',{ imageData },401,true);
  await login();
  await api(patch,'PATCH',{ imageData, version: 0 },409);
  await api('admin/menu/missing','PATCH',{ imageData },404);
  await api(patch,'PATCH',{ imageData, name: '卤蛋' },400);
  await api(patch,'PATCH',{ imageData, price: 0 },400);
  await api(patch,'PATCH',{ imageData, image: '' },400);
  await api(patch,'PATCH',{ image: missing },400);
  assert.equal((await fetch(base + missing)).status,404);
  for (const bad of [
    null, '', false, 45, {}, 'data:image/png;base64,' + sampleA, imageData + '!',
    jpegPrefix + '===/', asPhoto(Buffer.from('plain text')), asPhoto(Buffer.from([255,216,0,0,255,217])),
    asPhoto(raw.subarray(0,raw.length - 1)), asPhoto(dimensions),
    asPhoto(Buffer.concat([raw.subarray(0,raw.length - 12), Buffer.from([255,217])])),
    asPhoto(Buffer.concat([raw, Buffer.from('unrelated')]))
  ]) await api(patch,'PATCH',{ imageData: bad },400);
  await api(patch,'PATCH',{ imageData: asPhoto(Buffer.alloc(2 * 1024 * 1024 + 1)) },413);
  await api('orders','POST',{ note: 'a'.repeat(66000) },413);
  assert.equal(fs.existsSync(path.join(directory,'uploads')),false);
  const menu = await api('menu');
  assert.equal(menu.version,1);
  assert.equal(menu.items[0].image,'/images/roe.webp');
});
