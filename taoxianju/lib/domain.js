'use strict';

// 业务逻辑只依赖传入的存储接口和编号生成器。离线版使用同一套核价和状态规则。
function createDomain(makeToken) {
  const STEPS = ['new', 'preparing', 'ready', 'done'];

  const stamp = () => new Date().toISOString();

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
    return { version: 1, menu, orders: [], tableState: {
      tables: [{number:'01', label:'', active:true}], version:1, nextNumber:'02'
    } };
  }

  function fail(status, code, message, extra = {}) {
    throw Object.assign(new Error(message), { status, data: { code, error: message, ...extra } });
  }
  function bad(message) { fail(400, 'INVALID_INPUT', message); }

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

  function tableNumber(value) {
    if (typeof value !== 'string' || !/^\d{1,4}$/.test(value) || Number(value) === 0) return null;
    return String(Number(value)).padStart(2, '0');
  }
  function following(number) {
    return tableNumber(String(Number(number) + 1));
  }
  function tableState(data) {
    if (data.tableState) {
      const { tables, version, nextNumber } = data.tableState;
      return { tables:tables.map(({number, label, active}) => ({number, label, active})), version, nextNumber };
    }
    // 旧版允许手填桌号。只读时推导已有桌号，首次管理时才保存，删除后不再从历史订单恢复。
    const numbers = new Set(['01', '02', '03']);
    for (const order of data.orders) {
      const number = tableNumber(order.table);
      if (number) numbers.add(number);
    }
    const tables = [...numbers].sort((a,b) => Number(a) - Number(b))
      .map(number => ({ number, label:'', active:true }));
    return { tables, version:1, nextNumber:following(tables.at(-1).number) };
  }
  function activeTable(data, value) {
    const number = tableNumber(value);
    const { tables } = data.tableState || tableState(data);
    if (!number || !tables.some(t => t.number === number && t.active)) {
      fail(410, 'TABLE_UNAVAILABLE', '此桌码已停用或不存在，请联系店员。');
    }
    return { number, active:true };
  }
  function saveTables(store, method, number, body) {
    const allowed = { POST:['version','label'], PATCH:['version','label','active'], DELETE:['version'] };
    if (!plainObject(body) || !Object.hasOwn(allowed, method) ||
        Object.keys(body).some(key => !allowed[method].includes(key)) ||
        !validInt(body.version, 1, Number.MAX_SAFE_INTEGER)) bad('请检查桌码资料和版本');
    const state = tableState(store.data);
    if (body.version !== state.version) fail(409, 'VERSION_CONFLICT', '桌码已更新，请核对后重试', state);
    const hasLabel = Object.hasOwn(body, 'label');
    const hasActive = Object.hasOwn(body, 'active');
    const label = hasLabel ? field(body.label, '桌码备注', 24) : '';
    if (/[\t\r\n]/.test(label)) bad('桌码备注请填写一行文字');
    if (hasActive && typeof body.active !== 'boolean') bad('桌码状态有误');
    if (method === 'POST') {
      if (!state.nextNumber) fail(409, 'TABLE_LIMIT', '桌码已达到编号上限', state);
      state.tables.push({number:state.nextNumber, label, active:true});
      state.nextNumber = following(state.nextNumber);
    } else {
      const index = state.tables.findIndex(t => t.number === number);
      if (index < 0) fail(404, 'NOT_FOUND', '找不到该桌码');
      if (method === 'DELETE') state.tables.splice(index, 1);
      else {
        if (!hasLabel && !hasActive) bad('请指定要修改的桌码资料');
        if (hasLabel) state.tables[index].label = label;
        if (hasActive) state.tables[index].active = body.active;
      }
    }
    state.version++;
    store.save({ ...store.data, tableState:state });
    return tableState(store.data);
  }

  function orderInput(body) {
    const requestId = field(body.requestId, '请求编号', 128, true);
    if (!/^[a-z0-9_-]{8,128}$/i.test(requestId)) bad('请求编号格式有误');
    const mode = body.mode;
    if (!['dinein', 'takeout'].includes(mode)) bad('请选择堂食或打包');
    const raw = field(body.table ?? '', '桌号', 16, true);
    const scan = Object.hasOwn(body, 'sourceTable') ? field(body.sourceTable, '扫码桌号', 16, true) : raw;
    const selected = tableNumber(raw) || raw;
    const source = tableNumber(scan) || scan;
    const table = mode === 'dinein' ? selected : '';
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
    return { requestId, mode, table, selected, source, note, items };
  }

  // 只拷贝接口需要的字段。存储层以后增加内部字段时，不会自动出现在响应和消息中。
  function publicOrder(entry) {
    const {id, number, mode, table, note, total, status, createdAt, updatedAt} = entry;
    return {
      id, number, mode, table, note, total, status, createdAt, updatedAt,
      items: entry.items.map(({id, name, qty, price}) => ({id, name, qty, price})),
      history: entry.history.map(({status, at}) => ({status, at}))
    };
  }
  function publicDish(item) {
    const {id, name, category, price, description, tags, image, soldOut, active} = item;
    return {id, name, category, price, description, tags: [...tags], image, soldOut, active};
  }
  function publicMenu(store, all = false) {
    const { menu, version } = store.data;
    return { items: menu.filter(item => all || item.active).map(publicDish), version };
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
        previous.mode === mode && (tableNumber(previous.table) || previous.table) === table && previous.note === note &&
        (!previous.requestTables || (previous.requestTables.selected === input.selected &&
          previous.requestTables.source === input.source)) &&
        previous.items.length === input.items.length && input.items.every(line =>
          previous.items.some(p => p.id === line.id && p.qty === line.qty && p.price === line.price));
      if (!same) fail(409, 'DUPLICATE_REQUEST', '订单内容已变更，请重新确认', publicMenu(store));
      return { entry: previous, fresh: false };
    }
    // 先处理已受理订单的原样重试。堂食和打包新单均要核对选定桌号与扫码来源。
    activeTable(store.data, input.selected);
    if (input.source !== input.selected) activeTable(store.data, input.source);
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
      // 仅用于核对重试请求。打包订单的用餐桌号仍为空，接口只返回 publicOrder 声明的字段。
      requestTables: { selected:input.selected, source:input.source },
      mode, table, note, items, total, status: 'new', createdAt: at, updatedAt: at,
      history: [{ status: 'new', at }]
    };
    store.save({ ...store.data, orders: [entry, ...orders] });
    return { entry, fresh: true };
  }

  function advance(store, id, status) {
    const { orders } = store.data;
    const entry = orders.find(o => o.id === id);
    if (!entry) fail(404, 'NOT_FOUND', '找不到该订单');
    if (entry.status === status) return {order:publicOrder(entry), changed:false};
    if (!STEPS.includes(status) || STEPS.indexOf(status) !== STEPS.indexOf(entry.status) + 1) {
      fail(409, 'STATUS_CONFLICT', '订单进度已变化，请检查当前状态', { order: publicOrder(entry) });
    }
    const at = stamp();
    const next = { ...entry, status, updatedAt: at, history: [...entry.history, { status, at }] };
    store.save({ ...store.data, orders: orders.map(o => o.id === id ? next : o) });
    return {order:publicOrder(next), changed:true};
  }
  function saveDish(store, id, body) {
    const { menu, version } = store.data;
    if (Object.hasOwn(body, 'version') && version !== body.version) {
      fail(409, 'VERSION_CONFLICT', '菜单已更新，请检查后再保存', publicMenu(store, true));
    }
    const old = id === null ? null : menu.find(m => m.id === id);
    if (id !== null && !old) fail(404, 'NOT_FOUND', '找不到该菜品');
    const item = menuItem(body, old);
    if (menu.some(m => m.id !== item.id && m.name === item.name)) bad('这个菜名已经存在');
    if (Object.hasOwn(body, 'imageData')) item.image = store.saveImage(body.imageData);
    else if (Object.hasOwn(body, 'image') && /^\/images\/uploads-/i.test(item.image) &&
             (!UPLOAD_URL.test(item.image) || !store.hasImage(item.image))) bad('上传图片不存在，请重新选择');
    const next = old ? menu.map(m => m.id === item.id ? item : m) : [...menu, item];
    store.save({ ...store.data, menu: next, version: version + 1 });
    return { item: publicDish(item), ...publicMenu(store, true) };
  }
  return { initialData, decodeImageData, fail, bad, MAX_ENCODED_IMAGE, UPLOAD_URL,
    validInt, plainObject, publicMenu, publicOrder, placeOrder, advance, saveDish,
    tableState, activeTable, saveTables };
}
module.exports = { createDomain };
