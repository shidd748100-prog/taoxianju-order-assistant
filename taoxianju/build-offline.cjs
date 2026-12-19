'use strict';
// Run node build-offline.cjs here to refresh the standalone preview in the parent directory.
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve(__dirname, '..');
const root = __dirname;
const pub = path.join(root, 'public');
const read = file => fs.readFileSync(path.join(pub, file), 'utf8').replace(/\r\n/g, '\n');
const {createDomain} = require('./lib/domain');
const {createService} = require('./lib/service');
const escapeJS = obj => JSON.stringify(obj).replace(/</g, '\\u003c');
const img = (file, mime) => 'data:image/' + mime + ';base64,' + fs.readFileSync(path.join(pub, file)).toString('base64');
const logo = img('logo.svg', 'svg+xml');
const announcement = 'data:audio/wav;base64,'+fs.readFileSync(path.join(pub,'new-order.wav')).toString('base64');
const images = { '/logo.svg': logo };
// Build from named examples only. Never scan the store or bundle additional photos.
for (const {image} of createDomain().initialData().menu) {
  images[image] = img(image.slice(1), 'webp');
}
const core = createDomain.toString() + '\n' + createService.toString();

function initOffline(pages, images) {
  const makeToken = () => [...crypto.getRandomValues(new Uint8Array(20))].map(n=>n.toString(16).padStart(2,'0')).join('');
  /* CORE */
  const domain = createDomain(makeToken);
  const {initialData, decodeImageData, fail} = domain;
  // Uploaded photos are kept in this window only. Rebuilding the demo does
  // not copy business data or photos from a running restaurant installation.
  const store = {
    data: initialData(),
    save(next) { this.data = next; },
    saveImage(data) {
      decodeImageData(data);
      const path = '/images/uploads-' + makeToken() + makeToken().slice(0, 24) + '.jpg';
      images[path] = data;
      return path;
    },
    hasImage(path) { return Object.hasOwn(images, path); }
  };
  const clients = new Set(), preferences = new Map();
  const session = {
    getItem: k => preferences.get(k) ?? null,
    setItem: (k,v) => preferences.set(k, String(v)),
    removeItem: k => preferences.delete(k)
  };
  const emit = (c, event, data) => {
    const payload = JSON.stringify(data);
    queueMicrotask(() => { if (c.readyState === 1) c.dispatchEvent(new MessageEvent(event,{data:payload})); });
  };
  let key = true;
  const publishOrder = order => {
    for (const c of clients) {
      if (c.kitchen && key) emit(c, 'order', {order});
      else if (c.id === order.id) emit(c, 'order-changed', {});
    }
  };
  const service = createService(store, domain, {
    authenticated: session => key && session === true, publishOrder,
    publishTables: () => { for (const c of clients) emit(c, 'tables-changed', {}); },
    publishMenu: snapshot => { for (const c of clients) emit(c, 'menu', snapshot); }
  });
  class InPageStream extends EventTarget {
    constructor(path, secret) {
      super();
      const url = new URL(path, 'http://localhost');
      this.staff = url.pathname === '/api/admin/events';
      if (this.staff) service.requireStaff(key);
      this.kitchen = this.staff && url.searchParams.get('scope') !== 'menu';
      this.id = this.staff ? null : url.searchParams.get('id');
      if (this.id && this.id !== 'menu') {
        service.ownedOrder(this.id, requestVisitHash({headers:{'X-Visit-Key':secret}}));
      }
      clients.add(this);
      this.readyState = 0;
      queueMicrotask(() => {
        if(this.readyState === 2) return;
        this.readyState = 1;
        this.onopen?.();
        emit(this,'menu',service.menu());
      });
    }
    close() { this.readyState = 2; clients.delete(this); }
  }
  const json = (_, data, status = 200) => new Response(JSON.stringify(data), {status, headers:{'Content-Type':'application/json'}});
  const readBody = options => JSON.parse(options.body || '{}');
  // This mock runs entirely in one window. Keep visit credentials separate
  // from order data, including in browsers without SubtleCrypto on file URLs.
  const visits = new Map();
  function requestVisitHash(req) {
    const secret = new Headers(req.headers).get('X-Visit-Key');
    if (!/^[a-f0-9]{64}$/.test(secret || '')) fail(401,'VISIT_REQUIRED','请重新打开点单页');
    if (!visits.has(secret)) visits.set(secret, makeToken());
    return visits.get(secret);
  }
  async function request(path, req = {}) {
    const method = req.method || 'GET', route = new URL(path, 'http://localhost').pathname, res = null;
    try {
      if(route === '/api/info') return json(res, { demo: true, loggedIn:key, url:'', urls:[] });
      if(route === '/api/login') {
        if(readBody(req).demo !== true) fail(401,'LOCAL_ONLY','请通过演示入口进入');
        key = true; return json(res, { loggedIn:key });
      }
      if(route === '/api/logout') {
        key = false;
        for (const c of clients) if (c.staff) { emit(c,'logout',{}); queueMicrotask(()=>c.close()); }
        return json(res,{ loggedIn:key });
      }
      const result = await service.dispatch({method, route, session:req.credentials === 'omit' ? false : key,
        read:()=>readBody(req), visit:()=>requestVisitHash(req)});
      return json(res,result.data,result.status);
    } catch (err) {
      if (err.status) return json(res,err.data,err.status);
      throw err;
    }
  }
  window.offlineDemo = { request, session, InPageStream, image: path => images[path] || images['/logo.svg'] };
  window.fetch = request;
  window.displayOffline = (frame, path) => {
    const {pathname, search} = new URL(path,'http://localhost');
    const page = pages[pathname];
    if (!page) throw Error('未找到演示页 ' + pathname);
    frame.dataset.query = search;
    frame.srcdoc = page;
  };
}

function inline(doc) {
  return doc.replace(/<link[^>]+href="\/([a-z-]+\.css)"[^>]*>/gi, (_,file) => '<style>' + read(file) + '</style>')
    .replace(/<script[^>]*src="[^"]+"[^>]*><\/script>/gi,'')
    .replace('</head>', () => '<script>' + read('theme.js') + '</script></head>')
    .replaceAll('/logo.svg', logo);
}
function scene(name, files) {
  const bridge = [
    'window.fetch = parent.offlineDemo.request;',
    'window.EventSource = window.offlineEventSource = class extends parent.offlineDemo.InPageStream { constructor(path,key) { super(path,key); window.addEventListener("pagehide",()=>this.close(),{once:true}); } };'
  ].join('\n');
  const scripts = [bridge, ...files.map(file=>read(file)
    .replaceAll('/new-order.wav', announcement)
    .replaceAll('location.search', 'window.frameElement.dataset.query')
    .replaceAll('localStorage.', 'parent.offlineDemo.session.')
    .replaceAll('history.replaceState(', 'void(')
    .replace(/(<img\b[^>]*\bsrc=")\$\{([^}]+)\}"/g, (_,prefix,expr)=>prefix+'$'+'{parent.offlineDemo.image('+expr+')}\"')
    .replaceAll('src="/logo.svg"', 'src="'+logo+'"')
    .replace(/<nav aria-label="切换工作台">.*?<\/nav>/g, '')
    .replace(/<a class="solid" href="\/qr.html">.*?<\/a>/g, '')
  )];
  return inline(read(name)).replace('</body>', () => '<script>'+scripts.join('\n;\n')+'</script></body>');
}
const pages = {
  '/':scene('index.html',['assistant.js','customer.js']),
  '/kitchen':scene('kitchen.html',['receipt.js','staff.js']),
  '/admin':scene('admin.html',['staff.js']),
  '/qr.html':scene('qr.html',['qr.js'])
};
const boot = '('+initOffline.toString().replace('/* CORE */',()=>core)+')('+escapeJS(pages)+','+escapeJS(images)+');\n';
const controller = read('demo.js')
  .replace('frame.src=url','window.displayOffline(frame,url)') +
  '\n$("#resetDemo").onclick=()=>{if(confirm("清空本次演示的桌码、订单和菜单修改，重新开始吗？"))location.reload()};';
const html = inline(read('demo.html'))
  .replace(/<title>.*?<\/title>/, '<title>陶仙居 · 离线双屏演示</title>')
  .replace('鱼籽炸酱面</span>', '离线预览 · 刷新重置</span>')
  .replace('微信扫码</button>', '桌码管理</button>')
  .replace('</ol><small id="tip">','</ol><p><button id="resetDemo" style="border:1px solid #ccc;border-radius:24px;padding:10px 18px">重置演示</button></p><small id="tip">')
  .replace(/<p id="intro">.*?<\/p>/, '<p id="intro">当前是离线演示。用左屏点单，用下方按钮切换右屏视角。点「桌码管理」可新建、暂停或删除桌码，选「在演示中点餐」可切换左侧餐桌。现场扫码需启动门店服务。</p>')
  .replace('扫码点餐','模拟点餐')
  .replace(/<small id="tip">.*?<\/small>/, '<small id="tip">订单、菜单和实拍图只在当前页面生效。刷新或重置后清空，不会发送到真实门店，也不会产生扣款。</small>')
  .replace('</body>',()=>'<script>'+boot+controller+'</script></body>');
if (html.includes('frame.src=url') || html.includes('if(!$("#qrFrame")') || html.includes('href="/demo.css"')) throw Error('演示入口尚未转换');
fs.writeFileSync(path.join(out,'index.html'),html);
console.log('Built index.html',Buffer.byteLength(html),'bytes');

