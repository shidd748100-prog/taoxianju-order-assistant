// The screen preview and the printed copy use the same immutable order data.
// Only the public ticket number is printed. Never expose private order tokens.
(() => {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c]);
  const money = fen => (fen / 100).toFixed(2);
  const clock = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
  });
  function stamp(input) {
    const date = new Date(input);
    if (Number.isNaN(date.getTime())) return '未记录';
    const d = Object.fromEntries(clock.formatToParts(date).map(part => [part.type,part.value]));
    return `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}:${d.second}`;
  }
  function receiptHTML(order, width, printed = new Date()) {
    const placed = stamp(order.createdAt);
    const serial = escape(order.number);
    const reference = placed.replace(/\D/g,'') + serial;
    const eatIn = order.mode === 'dinein';
    const table = eatIn && order.table ? '　桌号：' + escape(order.table) : '';
    const original = order.items.reduce((sum, item) => sum + item.price * item.qty, 0);
    const row = (label, value, extra='') =>
      `<div class="bill-row ${extra}"><span>${label}</span><span>${value}</span></div>`;
    // No discount is applied by this store. Both amount columns are line totals.
    const items = order.items.map(item => {
      const amount = money(item.price * item.qty);
      return `<tr><td>${escape(item.name)}</td><td>${item.qty}份</td><td>${amount}</td><td>${amount}</td></tr>`;
    }).join('');
    const digits = Math.max(5,...order.items.map(i => money(i.price * i.qty).length));
    const roll = width === 58 ? 58 : 80;
    const col = Math.max(6,digits);
    return `<article class="receipt-paper" data-width="${roll}" style="--line-digits:${col}">
      <div class="bill-intro">
        <div class="bill-heading"><div>结账单</div><div>陶仙居鱼籽炸酱面</div></div>
        <div class="bill-info">
          <div class="bill-serial">流水号：<span>${serial}</span></div>
          <div>类型：${eatIn ? '堂食' : '打包'}${table}</div>
          <div>结账时间：未记录</div>
          <div>收银员：未记录</div>
          <div>单号：<span class="bill-id">${reference}</span></div>
        </div>
      </div>
      <table class="bill-lines" aria-label="菜品明细">
        <colgroup><col><col class="bill-qty"><col class="bill-money"><col class="bill-money"></colgroup>
        <thead><tr><th>品项</th><th>数量</th><th>小计</th><th>优惠价</th></tr></thead>
        <tbody>${items}</tbody>
      </table>
      ${order.note ? `<div class="bill-remark">备注：${escape(order.note)}</div>` : ''}
      <div class="bill-end">
        <div class="bill-totals">
          ${row('菜品价格合计',money(original))}
          ${row('订单金额',money(order.total))}
          ${row('可开票金额','未核定')}
        </div>
        ${row('应付金额',money(order.total),'bill-due' + (money(order.total).length > 9 ? ' bill-big' : ''))}
        <div class="bill-payment">
          ${row('支付方式','到店付款')}
          ${row('支付合计','未记录','bill-paid')}
        </div>
        <div class="bill-footer">
          <div>下单人：扫码顾客</div>
          <div>下单时间：<time>${placed}</time></div>
          <div>打印人：后厨终端</div>
          <div>打印时间：<time>${stamp(printed)}</time></div>
        </div>
      </div>
    </article>`;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { receiptHTML, stamp };
    return;
  }
  const modal = document.querySelector('#receipt-preview');
  const preview = document.querySelector('#receipt-body');
  const target = document.querySelector('#ticket');
  const widths = modal.querySelectorAll('button[data-roll]');
  const page = document.createElement('style');
  document.head.append(page);
  const key = 'txj.receipt.width';
  let current = null, width = 80;
  try { if (localStorage.getItem(key) === '58') width = 58; } catch {}
  function render() {
    if (!current) return;
    const html = receiptHTML(current,width);
    preview.innerHTML = html;
    target.innerHTML = html;
    widths.forEach(button=>button.setAttribute('aria-pressed',String(+button.dataset.roll===width)));
    // Measure a full, unscaled sheet. Add a little feed for printer rounding.
    const px = preview.firstElementChild.getBoundingClientRect().height;
    const mm = Math.ceil(px * 25.4 / 96) + 2;
    page.textContent = '@page { size: ' + width + 'mm ' + mm + 'mm; margin: 0; }';
  }
  function clear() {
    current = null;
    preview.replaceChildren();
    target.replaceChildren();
    page.textContent = '';
  }
  modal.addEventListener('close', () => { if (!modal.open) clear(); });
  document.querySelector('#receipt-close').onclick = () => modal.close();
  for (const button of widths) {
    button.onclick = () => {
      width = Number(button.dataset.roll);
      try { localStorage.setItem(key,String(width)); } catch {}
      render();preview.scrollTop=0;
    };
  }
  function refreshTime() {
    if (!current) return;
    const now = stamp(new Date());
    for (const root of [preview, target]) {
      const time = root.querySelector('.bill-footer div:last-child time');
      if (time) time.textContent = now;
    }
  }
  window.addEventListener('beforeprint',refreshTime);
  document.querySelector('#receipt-print').onclick = () => {
    if (!current) return;
    refreshTime();
    window.print();
  };
  window.receiptPrinter = {
    open(order) {
      current = order;
      modal.showModal();
      render();
      preview.scrollTop = 0;
    },
    close() {
      if (modal.open) modal.close();
      clear();
    }
  };
})();
