'use strict';
const { validatePinRecord } = require('./pin');

// 读取旧数据和落盘前均校验。旧单可以没有访问摘要，顾客接口不会返回此类订单。
function validateSnapshot(data) {
  function check(ok) {
    if (!ok) throw new Error('store.json 数据校验失败，未覆盖原文件，请核对备份');
  }
  const text = (s, max, required = false) => typeof s === 'string' &&
    (!required || s.trim().length > 0) && [...s].length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
  const id = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
  const price = n => Number.isSafeInteger(n) && n > 0 && n <= 999999;
  const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  function unique(set, value) {
    check(id(value) && !set.has(value));
    set.add(value);
  }
  check(data && Array.isArray(data.menu) && Array.isArray(data.orders) &&
    Number.isSafeInteger(data.version) && data.version > 0);
  if (Object.hasOwn(data, 'adminAuth')) validatePinRecord(data.adminAuth);
  const menu = new Set(), requests = new Set(), orders = new Set(), numbers = new Set();
  for (const item of data.menu) {
    check(item && text(item.name, 32, true) && text(item.category, 16, true) &&
      text(item.description, 120) && price(item.price) && typeof item.active === 'boolean' &&
      typeof item.soldOut === 'boolean' && Array.isArray(item.tags) && item.tags.length <= 8 &&
      item.tags.every(t => text(t, 16, true)) && text(item.image, 150) &&
      (!item.image || /^\/images\/[a-z0-9_-]+\.(?:webp|png|jpe?g)$/i.test(item.image)));
    unique(menu, item.id);
  }
  const steps = ['new','preparing','ready','done'];
  for (const o of data.orders) {
    check(o && (o.mode === 'dinein' ? text(o.table, 16, true) : o.mode === 'takeout' && o.table === '') &&
      text(o.note, 120) && time(o.createdAt) && time(o.updatedAt));
    unique(orders, o.id);
    unique(requests, o.requestId);
    unique(numbers, o.number);
    check(o.visitHash === undefined || (typeof o.visitHash === 'string' && /^[0-9a-f]{64}$/.test(o.visitHash)));
    check(Array.isArray(o.history) && o.history.length > 0 && o.history.length <= steps.length &&
      o.history.every((e, i) => e && e.status === steps[i] && time(e.at)) &&
      o.history.at(-1).status === o.status);
    check(Array.isArray(o.items) && o.items.length > 0 && o.items.length <= 100);
    const lines = new Set();
    let total = 0;
    for (const line of o.items) {
      check(line && text(line.name, 32, true) && price(line.price) &&
        Number.isInteger(line.qty) && line.qty >= 1 && line.qty <= 99);
      unique(lines, line.id);
      total += line.price * line.qty;
    }
    check(o.total === total);
  }
}

module.exports = { validateSnapshot };
