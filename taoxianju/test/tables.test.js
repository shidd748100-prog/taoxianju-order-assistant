'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, openDatabase } = require('../server');
const { createDomain } = require('../lib/domain');
const { validateSnapshot } = require('../lib/snapshot');

const row = (number, label = '', active = true) => ({number, label, active});
const order = (mode, table, sourceTable) => ({
  requestId:randomBytes(16).toString('hex'), mode, table, ...(sourceTable === undefined ? {} : {sourceTable}),
  items:[{id:'roe', qty:1, price:2600}]
});
const admin = '/admin/tables';

async function fixture(t, prepare) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'txj-tables-'));
  const file = path.join(directory, 'store.json');
  const guest = { 'X-Visit-Key':randomBytes(32).toString('hex') };
  let server, base, staff;
  async function stop() {
    if (!server?.listening) return;
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  t.after(async () => {
    await stop();
    for (const f of [file, path.join(directory,'store.sqlite'), path.join(directory,'store.sqlite.ready')]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    fs.rmdirSync(directory);
  });
  async function restart() {
    await stop();
    server = createServer({ directory, pin:'' });
    server.listen(0,'127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    const res = await fetch(base + '/login', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({demo:true})
    });
    assert.equal(res.status,200);
    staff = { Cookie:res.headers.get('set-cookie').split(';')[0] };
    await res.json();
  }
  async function request(route, method = 'GET', body, credentials = staff) {
    const res = await fetch(base + route, {
      method, headers:{'Content-Type':'application/json', ...credentials},
      body:JSON.stringify(body), signal:AbortSignal.timeout(4000)
    });
    assert.match(res.headers.get('cache-control'), /no-store/);
    return {status:res.status, data:await res.json()};
  }
  async function call(status, ...args) {
    const result = await request(...args);
    assert.equal(result.status, status, args[0] + ' ' + JSON.stringify(result.data));
    return result.data;
  }
  if (prepare) {
    const legacy = { data:createDomain(() => 'unused').initialData(), save(next){ this.data = next; } };
    prepare(legacy);
    fs.writeFileSync(file,JSON.stringify(legacy.data));
  }
  await restart();
  return {
    call, request, restart, guest, get staff() { return staff; },
    disk:() => openDatabase(directory).data,
    stream:() => fetch(base + '/events', {signal:AbortSignal.timeout(4000)})
  };
}

test('桌码管理要求独立店主会话，公共查询、默认桌号与变动通知均不含桌码备注', async t => {
  const { call, guest, staff, stream } = await fixture(t);
  for (const credentials of [{}, guest, {...staff,...guest}]) {
    await call(401,admin,'GET',undefined,credentials);
    await call(401,admin,'POST',{version:1},credentials);
    await call(401,admin+'/01','PATCH',{version:1,active:false},credentials);
    await call(401,admin+'/01','DELETE',{version:1},credentials);
  }
  assert.deepEqual(await call(200,admin), {tables:[row('01')],version:1,nextNumber:'02'});
  const events = await stream();
  const reader = events.body.getReader();
  const updated = await call(200,admin+'/01','PATCH',{version:1,label:'  靠窗位置  '});
  assert.deepEqual(updated.tables,[row('01','靠窗位置')]);
  let text = '';
  while (!text.includes('event: tables-changed\ndata: {}\n\n')) {
    const {done,value} = await reader.read();
    assert(!done);
    text += Buffer.from(value).toString();
  }
  await reader.cancel();
  assert.doesNotMatch(text,/靠窗位置|nextNumber/);
  const lookup = (url, status = 200) => call(status,url,'GET',undefined,{});
  await lookup('/tables',404);
  assert.deepEqual(await lookup('/tables/01'),{number:'01',active:true});
  assert.deepEqual(await lookup('/table-default'),{number:'01'});
  await call(200,admin+'/01','PATCH',{version:2,active:false});
  assert.deepEqual(await lookup('/table-default'),{number:null});
  const paused = await lookup('/tables/01',410);
  assert.equal(paused.code,'TABLE_UNAVAILABLE');
  assert.deepEqual(await lookup('/tables/99',410),paused);
  await call(200,admin+'/01','DELETE',{version:3});
  assert.deepEqual(await lookup('/tables/01',410),paused);
  assert.deepEqual(await lookup('/table-default'),{number:null});
});

test('并发添加仅保存一次，改价不改桌码版本，停启与删除重启后保留且不重复使用桌号', async t => {
  const { call, request, restart } = await fixture(t);
  const result = await Promise.all(['甲','乙'].map(label => request(admin,'POST',{version:1,label})));
  const added = result.find(r => r.status === 201)?.data;
  const conflict = result.find(r => r.status === 409)?.data;
  assert.equal(conflict?.code,'VERSION_CONFLICT');
  assert.equal(added?.version,2);
  assert.deepEqual(conflict.tables,added.tables);
  assert.deepEqual(added.tables.map(r=>r.number),['01','02']);
  assert.equal((await call(200,'/menu')).version,1);
  await call(200,'/admin/menu/roe','PATCH',{price:2700,version:1});
  assert.deepEqual(await call(200,admin),added);
  await call(200,admin+'/01','PATCH',{version:2,active:false});
  assert.deepEqual(await call(200,'/table-default'),{number:'02'});
  await call(200,admin+'/01','PATCH',{version:3,active:true});
  await call(409,admin+'/02','DELETE',{version:2});
  await call(200,admin+'/02','DELETE',{version:4});
  await restart();
  assert.deepEqual(await call(200,admin),{tables:[row('01')],version:5,nextNumber:'03'});
  assert.deepEqual(await call(201,admin,'POST',{version:5}),
    {tables:[row('01'),row('03')],version:6,nextNumber:'04'});
  assert.equal((await call(200,'/menu')).version,2);
});

test('停用或删除后拦截堂食、打包及无效扫码来源，已受理订单可幂等重试和查阅', async t => {
  const { call, guest, restart, disk } = await fixture(t);
  const submit = (expected, body) => call(expected,'/orders','POST',body,guest);
  await call(201,admin,'POST',{version:1});
  const original = [order('dinein','02','01'), order('takeout','02','01')];
  const accepted = await Promise.all(original.map(body=>submit(201,body)));
  assert.equal(accepted[0].order.table,'02');
  assert.equal(accepted[1].order.table,'');
  assert.doesNotMatch(JSON.stringify(accepted),/requestTables|sourceTable/);
  assert.doesNotMatch(JSON.stringify(await call(200,'/admin/orders')),/requestTables|sourceTable/);
  await submit(409,{...original[1],table:'01'});
  await submit(409,{...original[0],sourceTable:'02'});
  assert.equal(disk().orders.find(o=>o.mode==='takeout').table,'');
  async function blocked() {
    for (const mode of ['dinein','takeout']) {
      for (const body of [order(mode,'02'), order(mode,'01','02'), order(mode,'02','01')]) {
        assert.equal((await submit(410,body)).code,'TABLE_UNAVAILABLE');
      }
      await submit(400,order(mode,undefined));
    }
    for (const [i,body] of original.entries()) {
      assert.deepEqual(await submit(200,body),accepted[i]);
      assert.deepEqual(await call(200,'/orders/'+accepted[i].order.id,'GET',undefined,guest),accepted[i]);
    }
    assert.equal((await call(200,'/admin/orders')).orders.length,2);
  }
  await call(200,admin+'/02','PATCH',{version:2,active:false});
  await blocked();
  await call(200,admin+'/02','DELETE',{version:3});
  await restart();
  await blocked();
});

test('旧库迁移按数字补齐历史合法桌号，删除的桌码不会被旧订单恢复', async t => {
  const domain = createDomain(() => randomBytes(20).toString('hex'));
  const { call, restart, disk } = await fixture(t, store => {
    const { entry } = domain.placeOrder(store,order('dinein','01'),'a'.repeat(64));
    const { tableState, ...legacy } = store.data;
    const { requestTables, ...legacyEntry } = entry;
    const orders = ['10','004','4','3','101','0','包间'].map((table,i) => ({
      ...legacyEntry, id:'order'+i, number:'A'+i, requestId:'request'+i, table
    }));
    store.save({...legacy,orders});
  });
  assert.deepEqual(await call(200,admin), {
    tables:['01','02','03','04','10','101'].map(n=>row(n)),version:1,nextNumber:'102'
  });
  assert.deepEqual(await call(200,'/tables/004'),{number:'04',active:true});
  assert.deepEqual(disk().tableState,await call(200,admin));
  const updated = await call(200,admin+'/101','DELETE',{version:1});
  assert.deepEqual(disk().tableState,updated);
  await restart();
  assert.equal((await call(200,admin)).nextNumber,'102');
  await call(410,'/tables/101');
  assert.equal((await call(200,'/admin/orders')).orders.length,7);
});

test('桌号跨越 99，达到 9999 后停止分配，拒绝非法版本、状态、备注及损坏快照', () => {
  const domain = createDomain(() => 'unused');
  const store = {data:domain.initialData(),save(next) { validateSnapshot(next); this.data=next; }};
  for (const body of [{}, {version:'1'}, {version:1,number:'08'}, {version:1,label:'长'.repeat(25)}]) {
    assert.throws(() => domain.saveTables(store,'POST',null,body),{status:400});
  }
  assert.throws(() => domain.saveTables(store,'PATCH','01',{version:1,active:1}),{status:400});
  const state = store.data.tableState;
  for (const bad of [{tables:[row('1')]}, {tables:[row('01'),row('01')]}, {nextNumber:'01'},
    {tables:[row('02'),row('01')],nextNumber:'03'}, {tables:[row('01','','yes')]}, {version:0}]) {
    assert.throws(() => validateSnapshot({...store.data,tableState:{...state,...bad}}));
  }
  for (const nextNumber of ['99','100','9999']) {
    store.save({...store.data,tableState:{...store.data.tableState,nextNumber}});
    const saved = domain.saveTables(store,'POST',null,{version:store.data.tableState.version});
    assert.equal(saved.tables.at(-1).number,nextNumber);
    assert.equal(saved.nextNumber,nextNumber==='9999'?null:String(Number(nextNumber)+1));
  }
  const deleted = domain.saveTables(store,'DELETE','9999',{version:store.data.tableState.version});
  assert.equal(deleted.nextNumber,null);
  assert.throws(() => domain.saveTables(store,'POST',null,{version:deleted.version}),{status:409});
});
