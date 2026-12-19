'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { PassThrough } = require('node:stream');
const { createPinRecord, validatePinRecord, verifyPin } = require('../lib/pin');
const { setupPin } = require('../setup-pin');
const { openDatabase } = require('../server');

test('管理码采用独立随机盐，保留前导零，拒绝隐式转换和异常记录', async () => {
  const a = createPinRecord('0097'), b = createPinRecord('0097');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.deepEqual(Object.keys(a).sort(), ['hash', 'salt']);
  assert.match(a.salt, /^[0-9a-f]{32}$/);
  assert.match(a.hash, /^[0-9a-f]{128}$/);
  validatePinRecord(a);
  assert.equal(await verifyPin('0097', a), true);
  assert.equal(await verifyPin('0098', a), false);
  for (const bad of [null, 1234, ['0097'], ' 0097', '3.14', '123', '1'.repeat(13)]) {
    assert.throws(() => createPinRecord(bad));
    assert.equal(await verifyPin(bad, a), false);
  }
  for (const invalid of [null, {}, [], Object.create(a), { ...a, pin: '0097' },
    { ...a, salt: 'z'.repeat(32) }, { ...a, hash: a.hash.slice(2) }]) {
    assert.throws(() => validatePinRecord(invalid));
    await assert.rejects(verifyPin('0097', invalid));
  }
});

test('本机配置拒绝命令行参数与输入输出重定向，打开数据目录前即停止', async () => {
  const options = {
    args: [], input: { isTTY: true }, output: { isTTY: true },
    openDatabase() { assert.fail('不应打开数据库'); }
  };
  for (const extra of [{ args: ['91205976'] }, { input: {} }, { output: {} }]) {
    await assert.rejects(setupPin({ ...options, ...extra }), /本机终端/);
  }
});

test('隐藏输入与二次确认，原码不正确或取消设置时保持原文件，改码后重启验证', async t => {
  const parent = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent, 'txj-pin-'));
  const file = path.join(dir, 'store.sqlite');
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(dir)), parent);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    if (fs.existsSync(file+'.ready')) fs.unlinkSync(file+'.ready');
    fs.rmdirSync(dir);
  });
  const initial = openDatabase(dir).data;
  async function run(...answers) {
    const input = new PassThrough();
    input.isTTY = true;
    input.setRawMode = on => { input.isRaw = on; };
    let output = '', i = 0;
    const terminal = {
      isTTY: true,
      write(text) {
        output += text;
        if (text.endsWith('管理码 ')) {
          const answer = answers[i++];
          setImmediate(() => input.write(answer === undefined ? '\x03' : answer + '\r'));
        }
      }
    };
    try {
      await setupPin({ args: [], input, output: terminal, openDatabase: () => openDatabase(dir) });
    } finally {
      input.destroy();
      assert.equal(input.isRaw, false);
      for (const code of answers) assert.ok(!output.includes(code));
    }
  }
  const a = '01062539', b = '874109571659';
  await run(a, a);
  const stored = fs.readFileSync(file);
  assert.ok(!stored.includes(a));
  assert.equal(await verifyPin(a, openDatabase(dir).data.adminAuth), true);
  await assert.rejects(run(b), /原管理码有误/);
  await assert.rejects(run(a, b, a), /两次输入不一致/);
  await assert.rejects(run(a, 'bad!'), /4 至 12/);
  await assert.rejects(run(), /取消设置/);
  assert.deepEqual(fs.readFileSync(file), stored);
  await run(a, b, b);
  const { adminAuth, ...unchanged } = openDatabase(dir).data;
  assert.deepEqual(unchanged, initial);
  assert.equal(await verifyPin(a, adminAuth), false);
  assert.equal(await verifyPin(b, adminAuth), true);
});
