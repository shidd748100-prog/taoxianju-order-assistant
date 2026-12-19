'use strict';

// 全部案例均使用独立临时目录，直接核对数据库表与服务层返回，不触碰门店目录。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { openDatabase } = require('../server');
const { createDomain } = require('../lib/domain');
const { createPinRecord, verifyPin } = require('../lib/pin');

const domain = createDomain(() => randomBytes(20).toString('hex'));
const visit = 'b'.repeat(64);
const input = { requestId:'sqlite-request-01', mode:'dinein', table:'01', note:"少葱，O'Brien",
  items:[{id:'classic', price:1800, qty:1}, {id:'beef', price:2800, qty:1}] };

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent,'txj-sqlite-'));
  const file = path.join(dir,'store.sqlite'), legacy = path.join(dir,'store.json');
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(dir)),parent);
    assert.match(path.basename(dir),/^txj-sqlite-[a-z0-9]+$/i);
    for (const name of fs.readdirSync(dir)) {
      assert(['store.sqlite','store.sqlite.ready','store.json'].includes(name));
      fs.unlinkSync(path.join(dir,name));
    }
    fs.rmdirSync(dir);
  });
  function inspect(read) {
    const db = new DatabaseSync(file,{readOnly:true});
    try { return read(db); } finally { db.close(); }
  }
  return {dir,file,legacy,open:() => openDatabase(dir),inspect};
}

test('真实 SQLite 主库分表记录菜单、桌码、成交明细和状态记录，进程重启后按原请求去重', t => {
  const {dir,file,legacy,open,inspect} = fixture(t);
  const store = open();
  assert.equal(fs.existsSync(legacy),false);
  assert.equal(fs.readFileSync(file).subarray(0,16).toString('ascii'),'SQLite format 3\0');
  const {entry} = domain.placeOrder(store,input,visit);
  domain.advance(store,entry.id,'preparing');
  domain.saveDish(store,'beef',{price:2900, soldOut:true, version:1});
  domain.saveTables(store,'DELETE','01',{version:1});
  inspect(db => {
    const sale = db.prepare(`SELECT o.total_fen AS total, SUM(i.price_fen * i.qty) AS cost, COUNT(*) AS lines
      FROM orders o JOIN order_items i ON o.id=i.order_id WHERE o.id=? GROUP BY o.id`).get(entry.id);
    assert.deepEqual({...sale},{total:4600,cost:4600,lines:2});
    const steps = db.prepare('SELECT status FROM order_events WHERE order_id=? ORDER BY step').all(entry.id);
    assert.deepEqual(steps.map(s => s.status),['new','preparing']);
    assert.deepEqual({...db.prepare('SELECT price_fen,sold_out FROM menu_items WHERE id=?').get('beef')},
      {price_fen:2900,sold_out:1});
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dining_tables').get().n,0);
    assert.equal(db.prepare('SELECT next_table FROM store_meta').get().next_table,'02');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
  // 在独立进程重开同一临时数据库，不能依赖旧进程的内存快照。
  const script = `const {openDatabase}=require('./server');
    const {createDomain}=require('./lib/domain');
    const store=openDatabase(process.argv[1]);
    const result=createDomain(()=>{throw Error('重复下单')}).placeOrder(store,JSON.parse(process.argv[2]),process.argv[3]);
    console.log(JSON.stringify(result));`;
  const retry = JSON.parse(execFileSync(process.execPath,['-e',script,dir,JSON.stringify(input),visit],{
    cwd:path.resolve(__dirname,'..'), encoding:'utf8', windowsHide:true
  }));
  assert.equal(retry.fresh,false);
  assert.deepEqual(retry.entry,store.data.orders[0]);
  assert.equal(open().data.orders.length,1);
});

test('旧 JSON 只读导入一次，保留管理员校验值、桌号序列和历史订单，丢库拒绝用旧副本覆盖', async t => {
  const {file,legacy,open,inspect} = fixture(t);
  const pin = '31007850';
  const old = {data:domain.initialData(),save(next) {this.data=next;}};
  domain.saveTables(old,'POST',null,{version:1,label:'临时桌'});
  domain.saveTables(old,'DELETE','02',{version:2});
  domain.placeOrder(old,input,visit);
  const snapshot = {...old.data,adminAuth:createPinRecord(pin)};
  const text = JSON.stringify(snapshot,null,2);
  fs.writeFileSync(legacy,text);
  const store = open();
  assert.deepEqual(store.data,snapshot);
  assert.equal(await verifyPin(pin,store.data.adminAuth),true);
  inspect(db => {
    const saved = db.prepare('SELECT salt, pin_hash AS hash FROM admin_auth').get();
    assert.deepEqual({...saved},snapshot.adminAuth);
    assert.equal(db.prepare('SELECT count(*) AS n FROM dining_tables').get().n,1);
  });
  domain.saveTables(store,'POST',null,{version:3});
  assert.equal(open().data.tableState.tables.at(-1).number,'03');
  assert.equal(fs.readFileSync(legacy,'utf8'),text);
  fs.unlinkSync(file);
  assert.throws(open,/数据库缺失/);
  assert.equal(fs.readFileSync(legacy,'utf8'),text);
});

test('旧 JSON 损坏时拒绝新建，已初始化后忽略过期 JSON，损坏 SQLite 不自动重置', t => {
  const {file,legacy,open} = fixture(t);
  for (const bad of ['{','{"version":2}']) {
    fs.writeFileSync(legacy,bad);
    assert.throws(open,/格式异常|校验失败/);
    assert.equal(fs.existsSync(file),false);
    assert.equal(fs.readFileSync(legacy,'utf8'),bad);
  }
  fs.writeFileSync(legacy,JSON.stringify(domain.initialData()));
  const snapshot = open().data;
  fs.writeFileSync(legacy,'{');
  assert.deepEqual(open().data,snapshot);
  fs.writeFileSync(file,'corrupt');
  assert.throws(open);
  assert.equal(fs.readFileSync(file,'utf8'),'corrupt');
});

test('历史订单非法修改引发事务回滚，菜单、版本、订单与内存一致且后续仍可下单', t => {
  const {open,inspect} = fixture(t);
  const store = open();
  domain.placeOrder(store,input,visit);
  const snapshot = store.data;
  const revision = () => inspect(db => db.prepare('SELECT revision FROM store_meta').get().revision);
  const before = revision();
  const next = structuredClone(snapshot);
  next.menu[0].price++;
  next.version++;
  next.orders[0].items[0].name='改写原单';
  assert.throws(() => store.save(next),/成交明细/);
  assert.equal(revision(),before);
  assert.equal(store.data,snapshot);
  assert.deepEqual(open().data,snapshot);
  domain.placeOrder(store,{...input,requestId:'another-order'},visit);
  assert.equal(open().data.orders.length,2);
});

test('已设置管理码的数据库丢失校验记录后停止启动，不降级到演示模式', t => {
  const {open,file} = fixture(t);
  const store = open();
  store.save({...store.data,adminAuth:createPinRecord('95301729')});
  const db = new DatabaseSync(file);
  try { db.exec('DELETE FROM admin_auth'); }
  finally { db.close(); }
  assert.throws(open,/管理配置缺失/);
});
