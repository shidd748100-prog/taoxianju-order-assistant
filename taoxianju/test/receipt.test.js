'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { receiptHTML, stamp } = require('../public/receipt.js');

const order = {
  number: 'A031', mode: 'dinein', table: '03', note: '少葱，酱另放',
  createdAt: '2026-12-18T03:16:21.000Z', status: 'done',
  id:'privateLookupToken', requestId:'idempotencyKey',
  items: [
    {name:'老北京炸酱面',qty:2,price:1950},
    {name:'酸梅汤',qty:1,price:600}
  ],
  total:4500
};
test('堂食票据使用成交快照，份数、行金额和应付金额保留两位小数', () => {
  for (const w of [58,80]) {
    const text=receiptHTML(order,w);
    assert.ok(text.includes('data-width="'+w+'"'));
    assert.ok(text.includes('类型：堂食　桌号：03'));
    assert.ok(text.includes('备注：少葱，酱另放'));
    assert.ok(text.includes('<th>品项</th><th>数量</th><th>小计</th><th>优惠价</th>'));
    assert.ok(text.includes('<td>老北京炸酱面</td><td>2份</td><td>39.00</td><td>39.00</td>'));
    assert.ok(text.includes('<td>酸梅汤</td><td>1份</td><td>6.00</td><td>6.00</td>'));
    assert.ok(text.includes('应付金额</span><span>45.00'));
    assert.ok(text.includes('支付合计</span><span>未记录'));
    assert.doesNotMatch(text,/已付款|已收款|privateLookupToken|idempotencyKey/);
  }
});

test('补打单号稳定，打印时间取当次上海时间', () => {
  const a=receiptHTML(order,80,new Date('2026-12-18T03:16:45Z'));
  const b=receiptHTML(order,80,new Date('2026-12-18T16:17:32Z'));
  assert.equal(stamp(order.createdAt),'2026-12-18 11:16:21');
  assert.match(a,/20261218111621A031/);
  assert.equal(a.replace('2026-12-18 11:16:45','2026-12-19 00:17:32'), b);
});

test('打包单隐藏桌号，长菜名及备注按原文显示，大额订单不丢分', () => {
  const html=receiptHTML({...order,mode:'takeout',note:'打包 <b>葱</b> & 汤',
    items:[{name:'鱼籽拌面（双拼加肉）<img>',price:999999,qty:99}],total:98999901},58);
  assert.match(html,/类型：打包/);
  assert.doesNotMatch(html,/桌号|<img>|<b>/);
  assert.match(html,/&lt;img&gt;/);
  assert.match(html,/&lt;b&gt;葱&lt;\/b&gt; &amp; 汤/);
  assert.match(html,/99份<\/td><td>989999\.01<\/td><td>989999\.01/);
  assert.match(html,/应付金额<\/span><span>989999\.01/);
});
