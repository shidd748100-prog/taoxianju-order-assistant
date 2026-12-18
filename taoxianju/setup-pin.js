'use strict';

const readline = require('node:readline');
const { Writable } = require('node:stream');
const { createPinRecord, verifyPin } = require('./lib/pin');

class SetupError extends Error {}

async function setupPin({
  args = process.argv.slice(2), input = process.stdin, output = process.stdout,
  openDatabase = require('./server').openDatabase
} = {}) {
  if (args.length || !input.isTTY || !output.isTTY) {
    throw new SetupError('请在本机终端运行 node setup-pin.js。请勿通过命令行参数或管道传入管理码。');
  }
  const store = openDatabase();
  // 终端进入无回显模式。提示单独输出，readline 的编辑内容不转发到屏幕或文件。
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = readline.createInterface({ input, output: silent, terminal: true, historySize: 0 });
  terminal.on('SIGINT', () => terminal.close());
  function ask(prompt) {
    return new Promise((resolve, reject) => {
      if (terminal.closed) return reject(new SetupError('已取消设置。'));
      const cancel = () => reject(new SetupError('已取消设置。'));
      terminal.once('close', cancel);
      output.write(prompt);
      terminal.question('', answer => {
        terminal.off('close', cancel);
        output.write('\n');
        resolve(answer);
      });
    });
  }
  try {
    output.write('请先停止点单服务。设置 4 至 12 位数字管理码，建议至少 8 位。输入时不会显示字符。\n');
    if (Object.hasOwn(store.data, 'adminAuth')) {
      const old = await ask('请输入原管理码 ');
      if (!await verifyPin(old, store.data.adminAuth)) throw new SetupError('原管理码有误，未修改。');
    }
    const next = await ask('请输入新管理码 ');
    if (!/^[0-9]{4,12}$/.test(next)) throw new SetupError('管理码需为 4 至 12 位数字，未修改。');
    if (next !== await ask('请再次输入新管理码 ')) throw new SetupError('两次输入不一致，未修改。');
    store.save({ ...store.data, adminAuth: createPinRecord(next) });
    output.write('管理码已保存。请启动点单服务，使用新管理码登录。\n');
  } finally {
    terminal.close();
    silent.end();
  }
}

if (require.main === module) {
  setupPin().catch(error => {
    console.error(error instanceof SetupError ? error.message : '设置失败，请检查数据备份、目录权限及服务运行状态。');
    process.exitCode = 1;
  });
}
module.exports = { setupPin };
