'use strict';

// 本机手动入口。启动窗口负责运行点单服务，重复打开只访问现有网页。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const port = Number(process.env.PORT || 3080);
const origin = 'http://127.0.0.1:' + port;
const admin = origin + '/admin';

async function checkShop() {
  const opts = { redirect: 'error', signal: AbortSignal.timeout(4000) };
  const res = await fetch(admin, opts);
  const expected = fs.readFileSync(path.join(__dirname, 'taoxianju/public/admin.html'));
  if (!res.ok || !expected.equals(Buffer.from(await res.arrayBuffer()))) throw Error('页面不匹配');
  const info = await fetch(origin + '/api/info', opts);
  const data = await info.json();
  if (!info.ok || data.port !== port || !Array.isArray(data.urls) || data.storage !== 'sqlite') throw Error('服务信息不匹配');
  return data.url;
}

async function openAdmin() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口设置有误');
  let lan;
  try {
    lan = await checkShop();
    console.log('点单服务已在运行，SQLite 已就绪。');
  } catch (err) {
    if (err.cause?.code !== 'ECONNREFUSED') {
      throw Error('无法确认端口 ' + port + ' 上的服务属于本店，未打开后台。');
    }
    const server = require('./taoxianju/server.js').createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, process.env.HOST || '0.0.0.0', resolve);
    });
    try { lan = await checkShop(); }
    catch (error) { server.close(); throw error; }
    console.log('点单服务已启动。营业时请保留此窗口，可以最小化。关闭窗口即停止服务。');
  }
  console.log('店主后台  ' + admin);
  console.log('桌码管理  ' + origin + '/qr.html');
  console.log('后厨看板  ' + origin + '/kitchen');
  if (lan) console.log('同网点单  ' + lan + '/');
  if (process.env.NO_BROWSER === '1') return;
  const helper = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe');
  const browser = spawn(helper, ['url.dll,FileProtocolHandler', admin], { windowsHide: true, stdio: 'ignore' });
  browser.on('error', () => console.log('请在浏览器打开 ' + admin));
  browser.unref();
}

openAdmin().catch(error => {
  console.error('无法打开店主后台。' + error.message);
  process.exitCode = 1;
});
