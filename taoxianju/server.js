'use strict';

// 使用 Node.js 18+ 标准库。单进程本地演示，提供点单、出餐和菜单同步。
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const { randomBytes, timingSafeEqual, createHash } = require('node:crypto');

const PUBLIC = path.join(__dirname, 'public');
const STEPS = ['new', 'preparing', 'ready', 'done'];
const SESSION_TTL = 12 * 60 * 60 * 1000;
const makeToken = () => randomBytes(20).toString('hex');
const stamp = () => new Date().toISOString();
const loopback = ip => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
const plainObject = obj => !!obj && typeof obj === 'object' && !Array.isArray(obj);
const validInt = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_ENCODED_IMAGE = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);
const UPLOAD_URL = /^\/images\/uploads-[0-9a-f]{64}\.jpg$/;

function initialData() {
  const menu = [
    ['roe', '鱼籽炸酱面', '招牌面', 2600, '鱼籽、肉丁炸酱配手擀面，拌匀后粒粒鲜香。', ['招牌', '不辣', '鲜香']],
    ['classic', '老北京炸酱面', '招牌面', 1800, '猪肉丁慢熬炸酱，配黄瓜丝和豆芽。', ['经典', '不辣', '酱香']],
    ['beef', '红烧牛肉面', '招牌面', 2800, '红烧牛腩配热汤和青菜，带一点辣味。', ['微辣', '热汤', '牛肉']],
    ['sesame', '麻酱凉面', '招牌面', 1800, '芝麻酱拌凉面，搭配黄瓜丝和花生碎。', ['不辣', '凉拌', '清爽']],
    ['cucumber', '拍黄瓜', '小吃', 800, '现拍黄瓜拌蒜泥和香醋，酸香爽脆。', ['清爽', '不辣', '凉菜']],
    ['egg', '卤蛋', '小吃', 300, '酱卤鸡蛋一枚，适合搭配拌面。', ['不辣', '加菜']],
    ['tofu', '香酥豆腐', '小吃', 1200, '豆腐炸至外酥里嫩，配微辣蘸料。', ['微辣', '香酥']],
    ['plum', '酸梅汤', '饮品', 600, '乌梅、山楂和冰糖慢煮，酸甜冰爽。', ['冰饮', '酸甜']],
    ['soy', '豆浆', '饮品', 500, '黄豆现磨，温热微甜。', ['热饮', '微甜']]
  ].map(([id, name, category, price, description, tags]) => ({
    id, name, category, price, description, tags,
    image: '/images/' + id + '.webp', soldOut: false, active: true
  }));
  return { version: 1, menu, orders: [] };
}

// 每次更新都先将完整快照落盘，然后原子替换，最后才发布消息。
// 无法读取原文件时拒绝启动，避免覆盖历史订单。
function openStore(directory) {
  const dir = path.resolve(directory);
  if (dir === PUBLIC || dir.startsWith(PUBLIC + path.sep)) {
    throw new Error('请将 DATA_DIR 放在 public 目录外');
  }
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'store.json');
  function save(next) {
    const tmp = file + '.' + makeToken() + '.tmp';
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(next, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    store.data = next;
  }
  const uploads = path.join(dir, 'uploads');
  function hasImage(url) {
    if (!UPLOAD_URL.test(url) || !fs.existsSync(uploads) || fs.lstatSync(uploads).isSymbolicLink()) return false;
    const file = path.join(uploads, path.basename(url));
    return fs.existsSync(file) && fs.lstatSync(file).isFile() &&
      fs.realpathSync(file).startsWith(fs.realpathSync(dir) + path.sep);
  }
  function saveImage(data) {
    const bytes = decodeImageData(data);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const url = '/images/uploads-' + hash + '.jpg';
    if (hasImage(url)) return url;
    fs.mkdirSync(uploads, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(uploads).isSymbolicLink()) throw new Error('图片目录不可用');
    const file = path.join(uploads, path.basename(url));
    const tmp = file + '.' + makeToken() + '.tmp';
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
    return url;
  }
  function serveImage(req, res, url) {
    if (!hasImage(url)) fail(404, 'NOT_FOUND', '该图片不存在');
    const file = path.join(uploads, path.basename(url));
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': fs.statSync(file).size,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, max-age=31536000, immutable'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }
  const store = { save, saveImage, hasImage, serveImage };
  if (!fs.existsSync(file)) {
    save(initialData());
  } else {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data.menu) || !Array.isArray(data.orders) || !Number.isSafeInteger(data.version)) {
      throw new Error('store.json 格式异常，未覆盖原文件');
    }
    store.data = data;
  }
  return store;
}

function fail(status, code, message, extra = {}) {
  throw Object.assign(new Error(message), { status, data: { code, error: message, ...extra } });
}
function bad(message) { fail(400, 'INVALID_INPUT', message); }
function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
// 密钥由顾客端生成和保管。只接受请求头，不从网址、正文或店主登录态获取。
function requestVisitHash(req) {
  const value = req.headers['x-visit-key'];
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    fail(401, 'VISIT_REQUIRED', '缺少有效的本次点单凭证，请重新打开点单页');
  }
  return createHash('sha256').update(value, 'ascii').digest('hex');
}
async function readBody(req, menuEdit = false) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    fail(415, 'BAD_CONTENT_TYPE', '请使用 JSON 提交');
  }
  // 只有登录后的菜单保存允许额外携带一张图片。
  const limit = 65536 + (menuEdit ? MAX_ENCODED_IMAGE : 0);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) fail(413, 'BODY_TOO_LARGE', menuEdit ? '图片过大，请缩小至 2 MB 以内' : '内容过长');
    chunks.push(chunk);
  }
  let obj;
  try { obj = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { bad('提交内容格式有误'); }
  if (!plainObject(obj)) bad('提交内容格式有误');
  return obj;
}
function field(value, label, max, required = false) {
  if (typeof value !== 'string') bad(label + '格式有误');
  const trimmed = value.trim();
  if (required && !trimmed) bad('请填写' + label);
  if ([...trimmed].length > max) bad(label + '不能超过' + max + '字');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(trimmed)) bad(label + '含无效字符');
  return trimmed;
}

function decodeImageData(data) {
  const prefix = 'data:image/jpeg;base64,';
  if (typeof data !== 'string' || !data.startsWith(prefix)) bad('请上传 JPEG 图片');
  const encoded = data.slice(prefix.length);
  const tooLarge = () => fail(413, 'IMAGE_TOO_LARGE', '图片过大，请缩小至 2 MB 以内');
  if (encoded.length > MAX_ENCODED_IMAGE) tooLarge();
  if (!encoded || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded)) bad('图片编码有误');
  let binary;
  try { binary = atob(encoded); } catch { bad('图片编码有误'); }
  if (binary.length > MAX_IMAGE_BYTES) tooLarge();
  if (btoa(binary) !== encoded) bad('图片编码有误');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  validateJpeg(bytes);
  return bytes;
}

// 只接收画布输出的 8 位基线 JPEG。按 MCU 数量逐块读取霍夫曼编码，
// 检查每个块的直流与交流系数、填充位和文件结束标记，无需分配像素缓冲。
function validateJpeg(bytes) {
  const invalid = () => bad('图片不完整或格式有误，请重新选择照片');
  let pos = 0, width, height, restart = 0;
  const byte = () => { if (pos >= bytes.length) invalid(); return bytes[pos++]; };
  const word = () => byte() * 256 + byte();
  if (word() !== 0xffd8) invalid();
  const quant = new Set(), tables = new Map(), components = new Map();
  let maxH = 1, maxV = 1;
  // 逐段校验表及帧头，拒绝未知标记、越界段和多帧图像。
  while (true) {
    if (byte() !== 255) invalid();
    let marker = byte();
    while (marker === 255) marker = byte();
    const length = word(), end = pos + length - 2;
    if (length < 2 || end > bytes.length) invalid();
    if (marker >= 0xe0 && marker <= 0xef) {
      const headers = { 224: 'JFIF\0', 225: 'Exif\0\0', 226: 'ICC_PROFILE\0', 238: 'Adobe' };
      const head = headers[marker];
      if (!head || ![...head].every(c => byte() === c.charCodeAt(0)) || pos > end) invalid();
      pos = end;
    } else if (marker === 0xdb) {
      while (pos < end) {
        const id = byte();
        if (id > 3) invalid();
        for (let i = 0; i < 64; i++) if (!byte()) invalid();
        quant.add(id);
      }
    } else if (marker === 0xc0) {
      if (components.size || byte() !== 8) invalid();
      height = word(); width = word();
      if (!validInt(width, 1, 2048) || !validInt(height, 1, 2048)) bad('图片宽高需在 1 至 2048 像素之间');
      const count = byte();
      if (count !== 1 && count !== 3) invalid();
      for (let i = 0; i < count; i++) {
        const id = byte(), sampling = byte(), q = byte();
        const h = sampling >> 4, v = sampling & 15;
        if (!validInt(h, 1, 4) || !validInt(v, 1, 4) || components.has(id)) invalid();
        maxH = Math.max(maxH, h); maxV = Math.max(maxV, v);
        components.set(id, { q, blocks: h * v });
      }
    } else if (marker === 0xc4) {
      while (pos < end) {
        const id = byte();
        if ((id & ~0x13) !== 0) invalid();
        const counts = Array.from({ length: 16 }, byte);
        const symbols = counts.reduce((n, x) => n + x, 0);
        if (symbols === 0 || symbols > 256 || pos + symbols > end) invalid();
        const table = [];
        let code = 0;
        for (let i = 0; i < 16; i++) {
          const base = code, start = pos;
          code += counts[i];
          if (code >= (1 << (i + 1))) invalid();
          table.push({ base, start, limit: code });
          for (let j = 0; j < counts[i]; j++) {
            const symbol = byte();
            if (id < 16 ? symbol > 11 : (symbol & 15) > 10 ||
                (!(symbol & 15) && symbol !== 0 && symbol !== 0xf0)) invalid();
          }
          code <<= 1;
        }
        tables.set(id, table);
      }
    } else if (marker === 0xdd) {
      restart = word();
    } else if (marker === 0xda) {
      const count = byte();
      if (!count || count !== components.size) invalid();
      const scan = [], ids = new Set();
      for (let i = 0; i < count; i++) {
        const id = byte(), pair = byte(), c = components.get(id);
        const dc = tables.get(pair >> 4), ac = tables.get(16 + (pair & 15));
        if (!c || ids.has(id) || !quant.has(c.q) || !dc || !ac) invalid();
        ids.add(id);
        for (let n = 0; n < (count === 1 ? 1 : c.blocks); n++) scan.push({ dc, ac });
      }
      if (scan.length > 10 || byte() !== 0 || byte() !== 63 || byte() !== 0 || pos !== end) invalid();
      if (count === 1) maxH = maxV = 1;
      const units = Math.ceil(width / (8 * maxH)) * Math.ceil(height / (8 * maxV));
      let remaining = 0, bits = 0;
      const bit = () => {
        if (!remaining) {
          bits = byte();
          if (bits === 255 && byte() !== 0) invalid();
          remaining = 8;
        }
        return (bits >> --remaining) & 1;
      };
      const align = () => { while (remaining) if (!bit()) invalid(); };
      const skip = n => { for (let i = 0; i < n; i++) bit(); };
      const symbol = table => {
        let code = 0;
        for (const row of table) {
          code = code * 2 + bit();
          if (code < row.limit) return bytes[row.start + code - row.base];
        }
        invalid();
      };
      for (let m = 0; m < units; m++) {
        if (restart && m && m % restart === 0) {
          align();
          if (word() !== 0xffd0 + ((m / restart - 1) % 8)) invalid();
        }
        for (const block of scan) {
          skip(symbol(block.dc));
          let k = 1;
          while (k < 64) {
            const value = symbol(block.ac);
            if (!value) break;
            k += (value >> 4) + 1;
            if (k > 64) invalid();
            skip(value & 15);
          }
        }
      }
      align();
      if (word() !== 0xffd9 || pos !== bytes.length) invalid();
      return;
    } else invalid();
    if (pos !== end) invalid();
  }
}

function menuItem(body, old) {
  if (Object.hasOwn(body, 'imageData') && Object.hasOwn(body, 'image')) bad('请在上传照片和选用已有配图之间选择一种');
  const item = old ? { ...old } : {
    id: 'dish-' + makeToken().slice(0, 12), description: '', image: '', tags: [], active: true, soldOut: false
  };
  for (const key of ['name', 'category', 'price', 'description', 'image', 'tags', 'active', 'soldOut']) {
    if (Object.hasOwn(body, key)) item[key] = body[key];
  }
  item.name = field(item.name, '菜名', 32, true);
  item.category = field(item.category, '分类', 16, true);
  item.description = field(item.description, '菜品说明', 120);
  if (!validInt(item.price, 1, 999999)) bad('价格需在 0.01 元至 9999.99 元之间，以分为单位');
  if (typeof item.active !== 'boolean' || typeof item.soldOut !== 'boolean') bad('上下架或售罄状态有误');
  if (!Array.isArray(item.tags) || item.tags.length > 8) bad('最多添加 8 个标签');
  item.tags = [...new Set(item.tags.map(t => field(t, '标签', 16, true)))];
  item.image = field(item.image, '配图', 150);
  if (item.image && !/^\/images\/[a-z0-9_-]+\.(?:webp|png|jpe?g)$/i.test(item.image)) {
    bad('请选择本店图片或留空');
  }
  // 仅提示常见风险措辞，菜单发布前仍需店主复核。
  const wording = [item.name, item.category, item.description, ...item.tags].join('|').replace(/\s/g, '');
  if (/\u6700(?:正宗|佳|好|高|低|优|大|强|棒|鲜|美味|好吃|受欢迎)|\u7b2c[一1]|顶级|绝对|唯一|国家级|全网最低|治愈|治疗|降(?:糖|压|脂|血糖|血压|血脂)|养胃|排毒|抗癌|补血|减肥|美白|润肺|提高免疫力|增强免疫力|功效|疗效/i.test(wording)) {
    bad('请移除绝对化或功效宣传，改为描述食材、口味与做法');
  }
  return item;
}

function orderInput(body) {
  const requestId = field(body.requestId, '请求编号', 128, true);
  if (!/^[a-z0-9_-]{8,128}$/i.test(requestId)) bad('请求编号格式有误');
  const mode = body.mode;
  if (!['dinein', 'takeout'].includes(mode)) bad('请选择堂食或打包');
  const table = mode === 'dinein' ? field(body.table ?? '', '桌号', 16, true) : '';
  const note = field(body.note ?? '', '备注', 120);
  if (!Array.isArray(body.items) || !validInt(body.items.length, 1, 100)) bad('请选择 1 到 100 种菜品');
  const seen = new Set();
  const items = body.items.map(line => {
    if (!plainObject(line)) bad('菜品格式有误');
    const { id, qty, price } = line;
    if (typeof id !== 'string' || !id || seen.has(id)) bad('菜品编号有误或重复');
    seen.add(id);
    if (!validInt(qty, 1, 99)) bad('每种菜品可点 1 到 99 份');
    if (!validInt(price, 1, 999999)) bad('菜品价格有误，请刷新菜单');
    return { id, qty, price };
  });
  return { requestId, mode, table, note, items };
}

function publicOrder(entry) {
  const { requestId, visitHash, ...order } = entry;
  return order;
}
function publicMenu(store, all = false) {
  const { menu, version } = store.data;
  return { items: all ? menu : menu.filter(item => item.active), version };
}

function placeOrder(store, body, visitHash) {
  if (!visitHash) fail(401, 'VISIT_REQUIRED', '缺少有效的本次点单凭证，请重新打开点单页');
  const input = orderInput(body);
  const { requestId, mode, table, note } = input;
  const { orders, menu } = store.data;
  const previous = orders.find(o => o.requestId === requestId);
  if (previous) {
    // 客户端超时重试时，哪怕此时已改价，也只返回先前确认过的那份订单。
    const same = previous.visitHash === visitHash &&
      previous.mode === mode && previous.table === table && previous.note === note &&
      previous.items.length === input.items.length && input.items.every(line =>
        previous.items.some(p => p.id === line.id && p.qty === line.qty && p.price === line.price));
    if (!same) fail(409, 'DUPLICATE_REQUEST', '订单内容已变更，请重新确认', publicMenu(store));
    return { entry: previous, fresh: false };
  }
  let total = 0;
  const items = input.items.map(line => {
    const dish = menu.find(m => m.id === line.id && m.active);
    if (!dish) fail(409, 'UNAVAILABLE', '有菜品已下架，请重新选择', publicMenu(store));
    if (dish.soldOut) fail(409, 'SOLD_OUT', dish.name + '已售罄，请重新选择', publicMenu(store));
    if (dish.price !== line.price) fail(409, 'PRICE_CHANGED', dish.name + '已改价，请重新确认金额', publicMenu(store));
    total += dish.price * line.qty;
    return { id: dish.id, name: dish.name, qty: line.qty, price: dish.price };
  });
  const at = stamp();
  const entry = {
    id: makeToken(), requestId, visitHash, number: 'A' + String(orders.length + 1).padStart(3, '0'),
    mode, table, note, items, total, status: 'new', createdAt: at, updatedAt: at,
    history: [{ status: 'new', at }]
  };
  store.save({ ...store.data, orders: [entry, ...orders] });
  return { entry, fresh: true };
}

function addresses(host, port, preferred) {
  const entries = [];
  if (!loopback(host)) {
    for (const [name, rows] of Object.entries(os.networkInterfaces())) {
      for (const { address, family, internal } of rows || []) {
        if (internal || family !== 'IPv4' || address.startsWith('169.254.')) continue;
        if (host !== '0.0.0.0' && host !== '::' && address !== host) continue;
        const rank = /virtual|vmware|wsl|docker|vEthernet|vbox|vpn|tun/i.test(name) ? 4 :
          /wi-?fi|wlan|无线/i.test(name) ? 0 :
          /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address) ? 1 : 2;
        entries.push({ address, rank });
      }
    }
    if (net.isIPv4(preferred || '')) entries.push({ address: preferred, rank: -1 });
  }
  const ips = [...new Set(entries.sort((a, b) => a.rank - b.rank).map(row => row.address))];
  return ips.map(ip => 'http://' + ip + ':' + port);
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.gif': 'image/gif',
  '.mjs': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.wav': 'audio/wav'
};
function serveFile(req, res, pathname) {
  let name;
  try { name = decodeURIComponent(pathname); }
  catch { bad('页面地址有误'); }
  if (name === '/') name = '/index.html';
  if (/^\/(demo|admin|kitchen|qr)\/?$/.test(name)) name = name.replace(/\/$/, '') + '.html';
  const type = contentTypes[path.extname(name).toLowerCase()];
  if (!type || /[\\:\0]/.test(name) || name.split('/').some(segment => segment.startsWith('.'))) {
    fail(404, 'NOT_FOUND', '页面不存在');
  }
  const file = path.resolve(PUBLIC, '.' + name);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile() ||
      !fs.realpathSync(file).startsWith(fs.realpathSync(PUBLIC) + path.sep)) {
    fail(404, 'NOT_FOUND', '页面不存在');
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': type.startsWith('image/') || type.startsWith('font/') ? 'private, max-age=3600' : 'no-cache',
    'Content-Length': fs.statSync(file).size
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function createServer(options = {}) {
  const configuredPin = options.pin ?? process.env.ADMIN_PIN;
  const pin = configuredPin || '1234';
  if (!/^\d{4,12}$/.test(pin)) throw new Error('ADMIN_PIN 需为 4 至 12 位数字');
  const store = openStore(options.directory || process.env.DATA_DIR || path.join(__dirname, 'data'));
  const sessions = new Map();
  const failures = new Map();
  const clients = new Set();

  function authenticated(key) {
    const expiry = sessions.get(key);
    if (expiry && expiry > Date.now()) return true;
    sessions.delete(key);
    return false;
  }
  function emit(client, event, data) {
    if (client.res.destroyed || client.res.writableLength > 1024 * 1024) {
      client.res.destroy();
      clients.delete(client);
      return;
    }
    client.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }
  function publishOrder(order) {
    for (const c of clients) {
      // 带 id 参数的任何连接都属于顾客流。浏览器须另行携带凭证读取详情。
      if (c.id === null && authenticated(c.key)) emit(c, 'order', { order });
      else if (c.id === order.id) emit(c, 'order-changed', {});
    }
  }
  function stream(req, res, url, key) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
      'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'
    });
    res.write('retry: 1500\n\n');
    const client = { res, key, id: url.searchParams.get('id') };
    clients.add(client);
    res.on('close', () => clients.delete(client));
    emit(client, 'menu', publicMenu(store));
  }
  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const [key, expiry] of sessions) if (expiry < now) sessions.delete(key);
    for (const [ip, record] of failures) if (record.until < now) failures.delete(ip);
    for (const c of clients) {
      if (c.key && !authenticated(c.key) && c.id === null) {
        emit(c, 'logout', {});
        c.res.end();
        clients.delete(c);
      } else c.res.write(': ping\n\n');
    }
  }, 15000);
  heartbeat.unref();

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (!req.url.startsWith('/') || req.url.startsWith('//')) bad('页面地址有误');
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    const method = req.method;
    if (!route.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(method)) fail(405, 'METHOD', '请求方式不支持');
      if (UPLOAD_URL.test(route)) return store.serveImage(req, res, route);
      return serveFile(req, res, route);
    }
    const ip = req.socket.remoteAddress;
    // 只在浏览器和连接地址都指向本机时开放演示模式与网卡信息。
    const local = loopback(ip) && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host || '');
    if (req.headers.origin) {
      let origin;
      try { origin = new URL(req.headers.origin); } catch { /* 拒绝非同源、无效来源 */ }
      if (!origin || origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)) {
        fail(403, 'BAD_ORIGIN', '请从本店页面提交');
      }
    }
    const token = (req.headers.cookie || '').match(/(?:^|;\s*)txj_session=([a-f0-9]{40})(?:;|$)/)?.[1];
    const key = (configuredPin || local) && authenticated(token) ? token : '';
    if (method === 'GET' && route === '/api/info') {
      const port = server.address().port;
      const urls = local ? addresses(server.address().address, port, process.env.LAN_IP) : [];
      return json(res, {
        demo: local && !configuredPin, loggedIn: !!key, port,
        url: urls[0] || '', urls
      });
    }
    if (method === 'GET' && route === '/api/events') return stream(req, res, url, key);
    if (method === 'GET' && route === '/api/menu') return json(res, publicMenu(store));
    if (method === 'GET' && route.startsWith('/api/orders/')) {
      const visitHash = await requestVisitHash(req);
      const entry = store.data.orders.find(o => o.id === route.slice('/api/orders/'.length));
      // 未绑定的历史单只能从店主后台查阅。
      if (!visitHash || entry?.visitHash !== visitHash) fail(404, 'NOT_FOUND', '找不到该订单');
      return json(res, { order: publicOrder(entry) });
    }
    if (method === 'POST' && route === '/api/orders') {
      const visitHash = await requestVisitHash(req);
      const { entry, fresh } = placeOrder(store, await readBody(req), visitHash);
      const order = publicOrder(entry);
      if (fresh) publishOrder(order);
      return json(res, { order }, fresh ? 201 : 200);
    }
    if (method === 'POST' && route === '/api/login') {
      if (!configuredPin && !local) fail(403, 'LOCAL_ONLY', '当前仅支持在演示电脑本机登录');
      const body = await readBody(req);
      const now = Date.now();
      const attempts = failures.get(ip);
      if (attempts && attempts.until > now && attempts.count >= 8) {
        fail(429, 'TOO_MANY_ATTEMPTS', '尝试次数过多，请稍后再试');
      }
      const candidate = Buffer.from(String(body.pin ?? ''));
      if (candidate.length !== Buffer.byteLength(pin) || !timingSafeEqual(candidate, Buffer.from(pin))) {
        const count = attempts && attempts.until > now ? attempts.count + 1 : 1;
        failures.set(ip, { count, until: now + 60000 });
        fail(401, 'INVALID_PIN', '店主密码有误');
      }
      failures.delete(ip);
      const session = key || makeToken();
      sessions.set(session, now + SESSION_TTL);
      res.setHeader('Set-Cookie', 'txj_session=' + session + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200');
      return json(res, { loggedIn: true });
    }
    if (method === 'POST' && route === '/api/logout') {
      sessions.delete(key);
      res.setHeader('Set-Cookie', 'txj_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      for (const c of clients) if (key && c.key === key && c.id === null) {
        emit(c, 'logout', {});
        c.res.end();
        clients.delete(c);
      }
      return json(res, { loggedIn: false });
    }
    if (route.startsWith('/api/admin/')) {
      if (!key) fail(401, 'AUTH_REQUIRED', '请先登录店主后台');
      if (method === 'GET' && route === '/api/admin/orders') {
        return json(res, { orders: store.data.orders.map(publicOrder) });
      }
      if (method === 'PATCH' && route.startsWith('/api/admin/orders/')) {
        const { status } = await readBody(req);
        const { orders } = store.data;
        const entry = orders.find(o => o.id === route.slice('/api/admin/orders/'.length));
        if (!entry) fail(404, 'NOT_FOUND', '找不到该订单');
        if (entry.status === status) return json(res, { order: publicOrder(entry) });
        if (!STEPS.includes(status) || STEPS.indexOf(status) !== STEPS.indexOf(entry.status) + 1) {
          fail(409, 'STATUS_CONFLICT', '订单进度已变化，请检查当前状态', { order: publicOrder(entry) });
        }
        const at = stamp();
        const next = { ...entry, status, updatedAt: at, history: [...entry.history, { status, at }] };
        store.save({ ...store.data, orders: orders.map(o => o.id === next.id ? next : o) });
        const order = publicOrder(next);
        publishOrder(order);
        return json(res, { order });
      }
      if (method === 'GET' && route === '/api/admin/menu') return json(res, publicMenu(store, true));
      if ((method === 'POST' && route === '/api/admin/menu') ||
          (method === 'PATCH' && route.startsWith('/api/admin/menu/'))) {
        const body = await readBody(req, true);
        const { menu, version } = store.data;
        if (Object.hasOwn(body, 'version') && version !== body.version) {
          fail(409, 'VERSION_CONFLICT', '菜单已更新，请检查后再保存', publicMenu(store, true));
        }
        const old = method === 'PATCH' ? menu.find(m => m.id === route.slice('/api/admin/menu/'.length)) : null;
        if (method === 'PATCH' && !old) fail(404, 'NOT_FOUND', '找不到该菜品');
        const item = menuItem(body, old);
        if (menu.some(m => m.id !== item.id && m.name === item.name)) bad('这个菜名已经存在');
        if (Object.hasOwn(body, 'imageData')) item.image = store.saveImage(body.imageData);
        else if (Object.hasOwn(body, 'image') && /^\/images\/uploads-/i.test(item.image) &&
                 (!UPLOAD_URL.test(item.image) || !store.hasImage(item.image))) bad('上传图片不存在，请重新选择');
        const next = old ? menu.map(m => m.id === item.id ? item : m) : [...menu, item];
        store.save({ ...store.data, menu: next, version: version + 1 });
        const snapshot = publicMenu(store);
        for (const c of clients) emit(c, 'menu', snapshot);
        return json(res, { item, ...publicMenu(store, true) }, old ? 200 : 201);
      }
    }
    fail(404, 'NOT_FOUND', '找不到该接口');
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) return res.destroy();
      if (error.status && error.data) return json(res, error.data, error.status);
      console.error('请求处理失败', error.message);
      json(res, { code: 'SERVER_ERROR', error: '服务暂时不可用，请稍后重试' }, 500);
    });
  });
  server.on('close', () => clearInterval(heartbeat));
  return server;
}

if (require.main === module) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3080);
  if (!validInt(port, 1, 65535)) throw new Error('PORT 需为 1 至 65535 之间的整数');
  const app = createServer();
  app.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? '端口已被占用，请检查已有服务或更改 PORT' : error.message);
    process.exitCode = 1;
  });
  app.listen(port, host, () => {
    console.log('陶仙居鱼籽炸酱面');
    console.log('本机演示  http://127.0.0.1:' + port + '/demo');
    for (const url of addresses(app.address().address, port, process.env.LAN_IP)) {
      console.log('同网点餐  ' + url + '/?table=03');
    }
    if (!process.env.ADMIN_PIN) console.log('演示密码  1234（仅本机可登录）');
    console.log('按 Ctrl+C 关闭服务');
  });
}
module.exports = { createServer };
