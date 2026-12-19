'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../lib/storage.js');

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'txj-storage-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(root)), parent);
    assert.match(path.basename(root), /^txj-storage-[a-z0-9]+$/i);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const publicDir = path.join(root, 'public');
  const data = path.join(root, 'data');
  const file = path.join(data, 'store.sqlite');
  const uploads = path.join(data, 'uploads');
  fs.mkdirSync(publicDir);
  const options = {
    publicDir,
    initialData: () => ({ menu: [], orders: [], version: 1 }),
    decodeImageData: value => Buffer.from(value),
    validateSnapshot: value => {
      if (!Array.isArray(value.menu) || !Array.isArray(value.orders)) throw new Error('快照无效');
    },
    fail: status => { throw Object.assign(new Error(), { status }); }
  };
  return { root, publicDir, data, file, uploads, open: (dir = data) => openStore(dir, options) };
}

test('独立数据根拒绝与静态目录重叠、大小写别名和指向网页目录的联接', t => {
  const { root, publicDir, open } = fixture(t);
  assert.throws(() => open(root), /独立目录/);
  assert.throws(() => open(publicDir), /独立目录/);
  assert.throws(() => open(path.join(root, 'PUBLIC', 'data')), /独立目录/);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(publicDir, alias, 'junction');
  assert.throws(() => open(path.join(alias, 'a', 'b')), /独立目录/);
  assert.deepEqual(fs.readdirSync(publicDir), []);
});

test('启动和保存都检查快照，损坏时保留原文件，内存数据只读', t => {
  const { open, file, data } = fixture(t);
  const store = open();
  const previous = fs.readFileSync(file);
  assert.throws(() => store.data.orders.push({}), TypeError);
  assert.throws(() => store.save({ ...store.data, orders: 'bad' }), /快照无效/);
  assert.deepEqual(fs.readFileSync(file), previous);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(data).mode & 0o077, 0);
    assert.equal(fs.statSync(file).mode & 0o077, 0);
  }
  for (const bad of ['{', '{"menu":[]}', '']) {
    fs.writeFileSync(file, bad);
    assert.throws(() => open(), /门店数据库|not a database/);
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
});

test('旧实例拒绝覆盖其他实例保存的订单，失败保留原内存且不遗留临时文件', t => {
  const { open, file, data } = fixture(t);
  const first = open(), stale = open();
  const order = { id:'a', requestId:'a', number:'A001', mode:'takeout', table:'', note:'',
    items:[{id:'test',name:'样例',price:100,qty:1}], total:100, status:'new',
    createdAt:'2026-01-01', updatedAt:'2026-01-01', history:[{status:'new',at:'2026-01-01'}] };
  first.save({ ...first.data, orders: [order] });
  assert.throws(() => stale.save({ ...stale.data, orders: [{...order,id:'b'}] }), /其他服务修改/);
  assert.equal(stale.data.orders.length, 0);
  assert.deepEqual(open().data.orders, [order]);
  assert.deepEqual(fs.readdirSync(data).sort(), ['store.sqlite','store.sqlite.ready']);
  fs.unlinkSync(file);
  assert.throws(() => first.save(first.data), /其他服务修改/);
  assert.throws(() => open(), /数据库缺失/);
  assert.deepEqual(fs.readdirSync(data), ['store.sqlite.ready']);
});

test('拒绝读取或更新存在额外硬链接的数据文件，上传照片也不能通过硬链接读取', t => {
  const { open, file, root, uploads, data } = fixture(t);
  const store = open();
  const url = store.saveImage('one');
  const photo = path.join(uploads, path.basename(url));
  fs.linkSync(photo, path.join(root, 'copy.jpg'));
  assert.equal(store.hasImage(url), false);
  assert.throws(() => store.serveImage({ method: 'GET' }, {}, url), { status: 404 });
  assert.throws(() => store.saveImage('one'), /保存位置异常/);
  assert.deepEqual(fs.readdirSync(uploads), [path.basename(url)]);
  fs.linkSync(file, path.join(root, 'copy.sqlite'));
  assert.throws(() => open(), /无链接/);
  assert.throws(() => store.save(store.data), /无链接/);
  assert.deepEqual(fs.readdirSync(data).sort(), ['store.sqlite', 'store.sqlite.ready', 'uploads']);
});

test('拒绝启动后替换的上传目录，文件被修改后拒绝发送', t => {
  const { open, publicDir, uploads } = fixture(t);
  const store = open();
  const url = store.saveImage('one');
  assert.equal(store.saveImage('one'), url);
  assert.equal(store.hasImage(url), true);
  const photo = path.join(uploads, path.basename(url));
  fs.writeFileSync(photo, 'two');
  assert.equal(store.hasImage(url), false);
  assert.throws(() => store.serveImage({ method: 'GET' }, {}, url), { status: 404 });
  fs.renameSync(uploads, uploads + '-old');
  fs.symlinkSync(publicDir, uploads, 'junction');
  assert.throws(() => open(), /图片目录不可用/);
  assert.throws(() => store.saveImage('three'), /图片目录不可用/);
  assert.deepEqual(fs.readdirSync(publicDir), []);
});

test('数据根被替换后停止持久化，拒绝读写新位置', t => {
  const { open, data, publicDir } = fixture(t);
  const store = open();
  const url = store.saveImage('old');
  fs.renameSync(data, data + '-old');
  fs.symlinkSync(publicDir, data, 'junction');
  assert.equal(store.hasImage(url), false);
  assert.throws(() => store.save(store.data), /数据目录已变动/);
  assert.throws(() => store.saveImage('new'), /数据目录已变动/);
  assert.deepEqual(fs.readdirSync(publicDir), []);
});
