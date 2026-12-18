'use strict';

// The console owns this server. Closing the console also stops the service.
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('./server.js');

function openDemo(url) {
  if (process.env.NO_BROWSER === '1' || process.platform !== 'win32') return;
  const helper = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe');
  const browser = spawn(helper, ['url.dll,FileProtocolHandler', url], {
    windowsHide: true, stdio: 'ignore'
  });
  browser.on('error', () => console.log('请在浏览器中手动打开 ' + url));
  browser.unref();
}

async function launch() {
  const port = Number(process.env.PORT || '3080');
  const host = process.env.HOST || '0.0.0.0';
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT 需为 1 至 65535 之间的整数。');
  }
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const bound = server.address().address;
  const local = bound === '0.0.0.0' ? '127.0.0.1' : bound === '::' ? '::1' : bound;
  const origin = 'http://' + (local.includes(':') ? '[' + local + ']' : local) + ':' + port;
  console.log('\n陶仙居鱼籽炸酱面 · 扫码点单');
  console.log('双屏演示  ' + origin + '/demo');
  console.log('打印桌码  ' + origin + '/qr.html');
  console.log('店主后台  ' + origin + '/admin');
  console.log('后厨看板  ' + origin + '/kitchen');
  if (process.env.ADMIN_PIN) console.log('登录请使用你设置的店主管理码。');
  else console.log('本机演示管理码 1234，其他设备仅可点单。');
  if (local === '127.0.0.1' || local === '::1') {
    try {
      const response = await fetch(origin + '/api/info', { signal: AbortSignal.timeout(3000) });
      const { urls } = await response.json();
      for (const url of urls) console.log('同网点单  ' + url + '/?table=03');
      if (!urls.length) console.log('当前没有可用的局域网地址，可在本机演示。');
    } catch {
      console.log('未获取到同网地址，请检查网络并打开桌码页。');
    }
  } else {
    console.log('同网点单  ' + origin + '/?table=03');
  }
  console.log('\n演示期间请保持此窗口开启。按 Ctrl+C 或关闭窗口即可停止。');
  openDemo(origin + '/demo');
}

launch().catch(error => {
  if (error.code === 'EADDRINUSE') {
    console.error('端口 ' + (process.env.PORT || '3080') + ' 已被占用。若已启动，请使用原来的窗口。');
    console.error('若由其他程序占用，请按 README.md 的说明修改 PORT 后再启动。');
  } else {
    console.error('启动失败，' + error.message);
  }
  process.exitCode = 1;
});
