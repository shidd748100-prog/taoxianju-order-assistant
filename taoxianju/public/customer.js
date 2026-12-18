(() => {
'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[c]));
const money = (fen, fixed = false) => '¥' + (fen / 100).toFixed(fixed || fen % 100 ? 2 : 0);
const icons = {
  pin:'<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  chev:'<path d="m6 9 6 6 6-6"/>',
  bell:'<path d="M5 9a7 7 0 0 1 14 0c0 6 3 5 3 8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1c0-3 3-2 3-8m4 10a3 3 0 0 0 6 0"/>',
  eye:'<path d="M1 12S5 5 12 5s11 7 11 7-4 7-11 7S1 12 1 12Z"/><circle cx="12" cy="12" r="3"/>',
  bot:'<path d="M11 3C6 3 2 7 2 12c0 1.8.5 3.5 1.4 5L2 22l5-1.7c1.4.6 3 .9 4 .9 6 0 10-4 10-9.2M7 11v1m6-1v1m-5 3c1.2 1 3 1 4 0"/><path d="M18 1q0 5 5 5-5 0-5 5 0-5-5-5 5 0 5-5Z"/>',
  bag:'<path d="M5.7 7h12.6a2 2 0 0 1 2 1.8l1 10a3 3 0 0 1-3 3.2H5.7a3 3 0 0 1-3-3.2l1-10a2 2 0 0 1 2-1.8ZM8 10V6a4 4 0 1 1 8 0v4"/>',
  search:'<circle cx="10.5" cy="10.5" r="8"/><path d="m17 17 5 5"/>',
  filter:'<path d="M2 5h20M6 12h12m-8 7h4"/>',
  home:'<path d="M3 10 10 3a3 3 0 0 1 4 0l7 7v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><path d="M10 18h4" stroke="var(--cut, currentColor)"/>',
  book:'<rect x="4" y="2" width="16" height="20" rx="3"/><path d="M4 18h16M8 7h8m-8 4h5M7 2v16"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  back:'<path d="M21 12H3m7-7-7 7 7 7"/>',
  plus:'<path d="M5 12h14M12 5v14"/>',
  minus:'<path d="M5 12h14"/>',
  send:'<path d="M12 21V4m-7 7 7-7 7 7"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  copy:'<rect x="8" y="8" width="13" height="13" rx="3"/><path d="M5 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2"/>',
  ticket:'<path d="M4 22V4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v18l-4-3-4 3-4-3ZM8 7h8m-8 5h5"/>',
  voice:'<path d="M3 9h4l5-4v14l-5-4H3Zm13-1q4 4 0 8m3-11q7 7 0 14"/>',
  bowl:'<path d="M2 11h20a10 9 0 0 1-20 0Zm6 10h8M4 8l13-6M7 8l13-3"/>'
};
const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[key]}</svg>`;
$$('[data-icon]').forEach(node => {node.outerHTML = icon(node.dataset.icon);});
const params = new URLSearchParams(location.search);
function tableNumber(value) {
  const raw = String(value ?? '').trim();
  return /^\d{1,4}$/.test(raw) && Number(raw) > 0 ? String(Number(raw)).padStart(2,'0') : '';
}
// An explicit invalid code must never silently fall back to another table.
const defaultEntry = !params.has('table');
let sourceTable = tableNumber(params.get('table'));
const embedded = window.parent !== window;
const requestedOrder = params.get('view') === 'order' ? params.get('id') : null;
try { localStorage.removeItem('txj.orders'); } catch { /* No persistent storage in private WebViews. */ }

// Only a reload of this exact top-level history entry can resume a visit. A scan,
// another tab, or an embedded demo starts with a distinct credential.
function resumeVisit() {
  if (embedded || performance.getEntriesByType?.('navigation')[0]?.type !== 'reload') return null;
  const saved = history.state?.txjVisit;
  const sameScan = defaultEntry ? saved?.defaultEntry : sourceTable && saved?.sourceTable === sourceTable;
  return sameScan && /^[a-f0-9]{64}$/.test(saved.visitKey)
    && Array.isArray(saved.orders) ? saved : null;
}
const resumed = resumeVisit();
if (defaultEntry && resumed) sourceTable = tableNumber(resumed.sourceTable);
const visitKey = resumed?.visitKey || randomId(32);
// A guest and the store console can share a browser. Never send the console's
// session cookie, or forward a visit credential through an HTTP redirect.
const guestFetch = (path, options) => fetch(path, {
  ...options, credentials:'omit', mode:'same-origin', redirect:'error', cache:'no-store',
  // With no-referrer WebKit may send Origin: null on a same-origin POST.
  // Only disclose the shop origin, never the table query or the order URL.
  referrerPolicy:options?.method === 'POST' ? 'origin' : 'no-referrer'
});
let table = tableNumber(resumed?.table) || sourceTable;
let tableState = 'checking', tableRequest;
let mode = resumed?.mode || 'dinein', note = '', hidePrice = false;
let dishes = [], version = null, filter = '', showAvailable = false;
const cart = new Map();
const dishFor = id => dishes.find(d => d.id === id);
let lastOrders = resumed?.orders || [];
let chosenOrder, submitting = false, activeSheet = '', restoreFocus;
let chats = [], pending = null, memo = '', modeDraft;
function ownOrders() {
  return lastOrders.filter(order => order.table === table);
}
function saveVisit() {
  if (embedded) return;
  try {
    const onOrders = !$('#ordersView').hidden;
    history.replaceState({txjVisit:{visitKey, sourceTable, defaultEntry, table, mode, orders:lastOrders, chosenOrder, onOrders}}, '');
  } catch { /* Keep the visit in memory if the browser blocks history writes. */ }
}
function updateBell() {
  const unread = ownOrders().some(o => o.status && o.status !== o.seenStatus);
  $('#bell').classList.toggle('has-unread', unread);
  $('#bell').setAttribute('aria-label',unread ? '订单通知，有未读消息' : '订单通知');
}
// The demo's preview reads an isolated copy. No cross-origin messaging or writes
// to sibling frames, and no query parameter ever carries the credential.
if (embedded && window.frameElement) {
  window.txjVisitSnapshot = () => ({visitKey, table, orders:ownOrders().map(order=>({
    ...order, history:order.history?.map(e=>({...e}))
  }))});
}
function guestPreview() {
  if (!embedded || !requestedOrder) return null;
  try {
    const guest = window.parent.document.querySelector('#guest')?.contentWindow;
    if (!guest || guest === window) return null;
    const snapshot = guest.txjVisitSnapshot?.();
    return snapshot?.orders.some(o=>o.id===requestedOrder) ? snapshot : null;
  } catch { return null; }
}
let preview = guestPreview();
const visibleOrders = () => preview ? preview.orders : ownOrders();
function orderSummary(order, originTable) {
  return {
    id:order.id, number:order.number, createdAt:order.createdAt, total:order.total,
    mode:order.mode, table:order.mode === 'dinein' ? order.table : originTable,
    status:order.status, history:order.history, qty:order.items.reduce((sum,item)=>sum+item.qty,0),
    dishes:order.items.slice(0,2).map(i=>i.name).join('、') + (order.items.length>2?'等':'')
  };
}
function rememberOrder(order, originTable) {
  const summary = orderSummary(order, originTable);
  table = summary.table;
  mode = summary.mode;
  lastOrders = [summary,...lastOrders.filter(o=>o.id!==order.id)];
  updateMode();
  saveVisit();
}
const cartChanges = new Map();
function changeMessage() {
  return cartChanges.size ? [...cartChanges.values()].join('。') + '，请重新核对。' : '';
}
let toastTimer;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
function toast(message) {
  clearTimeout(toastTimer);
  $('#toast').hidden = false;
  $('#toast').textContent = message;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3300);
}
function scrollTop() { window.scrollTo({top:0,behavior:reduced?'auto':'smooth'}); }
function scrollMenu() { $('.searchbar').scrollIntoView({block:'start',behavior:reduced?'auto':'smooth'}); }
function updateNav() {
  const active = $('#homeView').hidden ? 'orders' : $('#ordering').hidden ? 'home' : cart.size ? 'cart' :
    $('.searchbar').getBoundingClientRect().top < 75 ? 'list' : 'home';
  $$('nav button').forEach(btn => {
    btn.classList.toggle('active',btn.id === active);
    if (btn.id === active) btn.setAttribute('aria-current','page');
    else btn.removeAttribute('aria-current');
  });
}
window.addEventListener('scroll',updateNav,{passive:true});
function clearFilter() {
  filter = ''; showAvailable = false;
  $('#search').value = '';
  renderMenu();
}
$('#home').onclick = () => { if ($('#homeView').hidden) goHome(); clearFilter(); scrollTop(); };
$('#list').onclick = () => { if ($('#homeView').hidden) goHome(); clearFilter(); scrollMenu(); };
function showSheet(key, title, markup) {
  if (!activeSheet) restoreFocus = document.activeElement;
  activeSheet = key;
  modeDraft = null;
  $('#tableError').hidden = true;
  $('#sheet').classList.toggle('assistant',key === 'ask');
  $('#sheetTitle').textContent = title;
  $('#sheetContent').innerHTML = markup;
  $('#shade').hidden = false;
  $('#app').inert = true;
  document.body.classList.add('locked');
  $('#sheet').focus({preventScroll:true});
  $('#sheetContent').scrollTop = 0;
  $('#toast').hidden = true;
}
function closeSheet() {
  if (submitting) return;
  modeDraft = null;
  // A successful checkout opens the detail view, which subscribes to the order.
  const changedScope = activeSheet === 'mode';
  activeSheet = '';
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  $('#shade').hidden = true;
  $('#sheetContent').innerHTML = '';
  document.body.classList.remove('locked');
  $('#app').inert = false;
  restoreFocus?.focus({preventScroll:true});
  if (changedScope) {
    saveVisit();
    if (watchId() !== watched) connect();
  }
}
$('#close').onclick = closeSheet;
$('#shade').onclick = ev => { if(ev.target === $('#shade')) closeSheet(); };
document.addEventListener('keydown',ev => { if (ev.key === 'Escape' && activeSheet) closeSheet(); });
function updateMode() {
  updateBell();
  $('#location').textContent = !table ? '扫码点单' : mode === 'dinein' ? table + ' 桌 · 堂食' : '打包带走';
  $('#mode').innerHTML = (mode === 'dinein' ? '堂食' : '打包') + icon('chev');
}
const invalidTable = '该桌码已停用或失效，请向店员索取新桌码。';
const invalidChoice = '该桌号不存在或已停用，请核对桌号。';
const checkFailed = '暂时无法确认桌码，请检查网络后重试。';
function renderTableAccess() {
  const ready = tableState === 'active';
  const blocked = tableState === 'source' || tableState === 'selected';
  $('#ordering').hidden = !ready;
  $('#tableUnavailable').hidden = !blocked;
  $('#checkingTable').hidden = ready || blocked;
  $('#checkingTable').textContent = tableState === 'error' ? checkFailed : '正在确认桌码…';
  $('#tableOrders').hidden = !ownOrders().length;
  $('#changeTable').hidden = tableState !== 'selected';
  $('#resumeOrder').hidden = !pending;
  $('#address').disabled = !ready && tableState !== 'selected';
  $('#list').disabled = !ready;
  $('#cart').disabled = !ready && !pending;
  if (blocked && ['ask','filter'].includes(activeSheet)) closeSheet();
  if (modeDraft) {
    const err = tableState === 'source' ? invalidTable : tableState === 'error' ? checkFailed :
      modeDraft.error || (tableState === 'selected' && modeDraft.table === table ? invalidChoice : '');
    $('#tableError').textContent = err;
    $('#tableError').hidden = !err;
    // Let guests finish editing after an error, including for takeaway.
    if (err) modeDraft.editTable = true;
    $('#tableWrap').hidden = activeSheet === 'checkout' && modeDraft.mode === 'takeout' && !modeDraft.editTable;
    $('#tableLabel').textContent = modeDraft.mode === 'takeout' ? '点单桌号' : '桌号';
    const save = $('#saveMode') || $('#submitOrder');
    save.disabled = submitting || tableState === 'source' || modeDraft.checking;
  }
  updateNav();
}
async function tableActive(number, signal) {
  const res = await guestFetch('/api/tables/'+number, {signal});
  if (res.status === 410) return false;
  if (!res.ok) throw Error();
  const data = await res.json();
  return data.active === true && data.number === number;
}
// Keep the scan bound to its original source even after a manual table change.
// Check the draft separately so incomplete input cannot switch the order list.
async function refreshTables(draft) {
  tableRequest?.abort();
  const request = new AbortController();
  tableRequest = request;
  const {signal} = request;
  const timeout = setTimeout(()=>request.abort(),9000);
  try {
    if (defaultEntry && !sourceTable) {
      const res = await guestFetch('/api/table-default', {signal});
      if (!res.ok) throw Error();
      const first = tableNumber((await res.json()).number);
      if (tableRequest !== request) return false;
      if (first) {
        sourceTable = table = first;
        updateMode();
        saveVisit();
      }
    }
    const numbers = [...new Set([sourceTable,table,draft?.table].filter(Boolean))];
    const active = await Promise.all(numbers.map(n=>tableActive(n,signal)));
    if (tableRequest !== request) return false;
    const enabled = n => active[numbers.indexOf(n)];
    tableState = !enabled(sourceTable) ? 'source' : !enabled(table) ? 'selected' : 'active';
    if (draft && modeDraft === draft) {
      draft.error = enabled(draft.table) ? '' : invalidChoice;
      return tableState !== 'source' && !draft.error;
    }
  } catch {
    if (tableRequest === request) tableState = 'error';
  } finally {
    clearTimeout(timeout);
    if (tableRequest === request) {
      tableRequest = null;
      renderTableAccess();
    }
  }
  return false;
}
function switcher() {
  return `<div class="row segment"><button type="button" data-mode="dinein">堂食</button><button type="button" data-mode="takeout">打包</button></div>
    <label id="tableWrap" class="row input-row"><span id="tableLabel">桌号</span><input id="table" inputmode="numeric" maxlength="4" type="text" enterkeyhint="done" value="${html(table)}" placeholder="填写桌号"></label>`;
}
function wireMode() {
  function update(choice, editTable = false) {
    modeDraft = { mode:choice, table:tableNumber($('#table').value), checking:false, editTable };
    $$('[data-mode]').forEach(node => node.setAttribute('aria-pressed',node.dataset.mode === choice));
    renderTableAccess();
  }
  $$('[data-mode]').forEach(node => { node.onclick = () => update(node.dataset.mode); });
  $('#table').oninput = () => update(modeDraft.mode,true);
  update(mode);
}
async function tableReady() {
  const draft = modeDraft;
  if (!draft || draft.checking) return false;
  if (!draft.table) {
    draft.error = '请填写 1 至 9999 之间的桌号。';
    renderTableAccess();
    $('#table').focus();
    return false;
  }
  draft.checking = true;
  renderTableAccess();
  const valid = await refreshTables(draft);
  draft.checking = false;
  if (draft !== modeDraft) return false;
  renderTableAccess();
  return valid;
}
function modeSheet() {
  showSheet('mode','用餐方式',`<div class="scroll">${switcher()}</div><button id="saveMode" class="primary">确定</button>`);
  wireMode();
  $('#saveMode').onclick = async () => {
    if (!await tableReady()) return;
    ({mode,table} = modeDraft);
    tableState = 'active';
    updateMode();
    closeSheet();
    renderTableAccess();
  };
}
$('#changeTable').onclick = $('#mode').onclick = $('#address').onclick = modeSheet;
$('#tableOrders').onclick = showOrders;
$('#resumeOrder').onclick = checkout;
updateMode();
renderTableAccess();

function photo(dish) {
  const src = typeof dish.image === 'string' && /^\/images\/[a-z0-9_-]+\.(?:webp|png|jpe?g)$/i.test(dish.image) ? dish.image : '/logo.svg';
  return `<img class="photo" alt="" src="${src}">`;
}
// Capture failed downloads from dynamically rendered cards; the offline logo is an inline image.
document.addEventListener('error', event => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.classList.contains('photo')) {
    const fallback = $('.shop img').src;
    if (image.src !== fallback) image.src = fallback;
  }
}, true);
function controls(dish) {
  const id = html(dish.id), name = html(dish.name), qty = cart.get(dish.id)?.qty || 0;
  if (dish.soldOut) return '<span class="tag out">已售罄</span>';
  return `<div class="row stepper">${qty ? `<button class="circle minus" data-minus="${id}" aria-label="减少一份${name}">${icon('minus')}</button><b>${qty}</b>` : ''}
    <button class="circle plus" data-add="${id}" aria-label="加一份${name}">${icon('plus')}</button></div>`;
}
function card(dish, featured = false) {
  const badge = featured ? `<span class="tag">${html(dish.tags.filter(t=>t!=='招牌').slice(0,2).join(' · ') || dish.category)}</span>` : '';
  return `<article class="dish ${featured ? 'featured' : ''} ${dish.soldOut ? 'sold' : ''}">
    ${photo(dish)}
    <div class="info">${badge}<h3>${html(dish.name)}</h3><p>${html(dish.description || dish.tags.join(' · ') || dish.category)}</p></div>
    <div class="row buy"><strong>${money(dish.price)}</strong>${controls(dish)}</div>
  </article>`;
}
function renderMenu() {
  const terms = $('#search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = !!(terms.length || filter || showAvailable);
  const featured = dishes.find(d => !d.soldOut) || dishes[0];
  $('#feature').hidden = !featured || filtering;
  $('#featured').innerHTML = !$('#feature').hidden ? card(featured,true) : '';
  const items = dishes.filter(d => {
    const desc = [d.name,d.category,d.description,...d.tags].join(' ').toLowerCase();
    return (!filter || d.category === filter) && (!showAvailable || !d.soldOut) && terms.every(term => desc.includes(term));
  });
  $('#selection').hidden = !(filter || showAvailable);
  $('#selection').innerHTML = `<button class="tag" data-reset>${html([filter,showAvailable ? '仅看在售' : ''].filter(Boolean).join(' · '))}${icon('close')}</button>`;
  $('#menuTitle').textContent = filtering ? `找到 ${items.length} 道菜` : '全部菜单';
  const remaining = filtering ? items : items.filter(d => d.id !== featured?.id);
  $('#menuSection').hidden = !filtering && !!featured && !remaining.length;
  $('#menu').innerHTML = remaining.map(d => card(d)).join('') || `<div class="empty">${filtering ? '没找到匹配的菜品<button class="pill" data-reset>查看全部</button>' : '暂无菜品，请稍后再来'}</div>`;
  updateNav();
}
$('#search').oninput = renderMenu;
$('#search').onsearch = renderMenu;
$('#search').onkeydown = ev => {if (ev.key === 'Enter') { ev.target.blur(); scrollMenu(); }};
$('#filter').onclick = $('#category').onclick = () => {
  const categories = ['', ...new Set(dishes.map(d=>d.category))];
  showSheet('filter','筛选菜品',`<div class="scroll">
    <div class="chips">${categories.map(c => `<button data-cat="${html(c)}" aria-pressed="${c===filter}">${html(c||'全部')}</button>`).join('')}</div>
    <label class="row availability"><input id="available" type="checkbox" ${showAvailable?'checked':''}>仅看在售</label>
    </div><button id="applyFilter" class="primary">查看菜品</button>`);
  $$('[data-cat]').forEach(btn => btn.onclick = () => {
    $$('[data-cat]').forEach(other => other.setAttribute('aria-pressed',other===btn));
  });
  $('#applyFilter').onclick = () => {
    filter = $('[data-cat][aria-pressed=true]').dataset.cat;
    showAvailable = $('#available').checked;
    closeSheet(); renderMenu(); scrollMenu();
  };
};

function totals() {
  let qty=0,total=0;
  cart.forEach(item => { qty += item.qty; total += item.qty * item.price; });
  return {qty,total};
}
function renderSummary() {
  const {qty,total} = totals();
  $('#amount').textContent = hidePrice ? '••••' : money(total, true);
  $('#amountTitle').textContent = qty ? `本单合计 · ${qty} 份` : '本单合计';
  $('#badge').hidden = !qty;
  $('#badge').textContent = qty > 99 ? '99+' : String(qty);
  $('#cartLabel').textContent = qty && !hidePrice ? money(total) : '购物袋';
  $('#cart').setAttribute('aria-label',qty ? '去结算，共' + qty + '份' : '购物袋');
  updateNav();
}
$('#hidePrice').onclick = () => {
  hidePrice = !hidePrice;
  $('#hidePrice').setAttribute('aria-label', hidePrice ? '显示金额' : '隐藏金额');
  $('#hidePrice').classList.toggle('strike',hidePrice);
  renderSummary();
};
function changeQty(id, delta) {
  if (submitting) return;
  const dish = dishFor(id);
  if (pending) { checkout(); toast('请先确认上一笔订单是否提交成功'); return; }
  if (tableState !== 'active' && activeSheet !== 'checkout') return;
  if (!dish || dish.soldOut) { toast('这道菜暂时无法购买'); return; }
  const qty = (cart.get(id)?.qty || 0) + delta;
  if (qty > 99) {toast('单道菜每单限 99 份');return;}
  // A fresh selection supersedes a previous removal. Keep other line warnings visible.
  const previousWarning = changeMessage();
  if (!cart.size && qty > 0) cartChanges.clear();
  else if (!cart.has(id) || qty === 0) cartChanges.delete(id);
  if (previousWarning && $('#toast').textContent === previousWarning && previousWarning !== changeMessage()) {
    $('#toast').hidden = true;
  }
  if (qty > 0) cart.set(id,{qty,id,price:dish.price});
  else cart.delete(id);
  renderSummary(); renderMenu();
  if (activeSheet === 'checkout') renderBag();
  if (activeSheet === 'ask') renderChat();
}
document.addEventListener('click',ev => {
  const node = ev.target.closest('[data-add],[data-minus],[data-reset]');
  if (!node) return;
  if (node.hasAttribute('data-reset')) { clearFilter(); scrollMenu(); return; }
  changeQty(node.dataset.add || node.dataset.minus, node.dataset.add ? 1 : -1);
});

function renderBag() {
  const {qty,total} = totals();
  $('#changes').hidden = !cartChanges.size;
  $('#changes').textContent = changeMessage();
  $('#lines').innerHTML = [...cart.values()].map(line => {
    const dish = dishFor(line.id);
    return `<div class="row line">${photo(dish)}<div class="grow"><h3>${html(dish.name)}</h3>
      <p>${money(line.price)} × ${line.qty}　<b>${money(line.price*line.qty)}</b></p></div>${controls(dish)}</div>`;
  }).join('') || '<div class="empty">还没选菜，去看看菜单吧。</div>';
  $('#settings').hidden = !qty;
  $('#submitOrder').innerHTML = qty ? `<span>${qty} 份 · ${money(total,true)}</span><span>提交订单</span>` : '去选菜';
  $('#submitOrder').classList.toggle('split', !!qty);
  $('#submitOrder').disabled = submitting || tableState === 'source' || modeDraft?.checking;
}
function checkout() {
  if (!pending && tableState !== 'active') {
    if (activeSheet) closeSheet();
    goHome();
    return;
  }
  if (pending) {
    showSheet('retry','确认提交结果',`<div class="scroll"><p>还未收到回执。点击重试，将使用原订单编号提交，避免重复下单。</p>
      <p>${html(pending.mode === 'dinein' ? pending.table+' 桌' : '打包')}　${money(pending.items.reduce((n,i)=>n+i.qty*i.price,0),true)}</p></div>
      <button class="primary" id="submitOrder">重试原订单</button>`);
  } else {
    showSheet('checkout','确认订单',`<div class="scroll">
      <div id="changes" role="alert" hidden></div>
      <div id="lines"></div>
      <div id="settings">
        ${switcher()}
        <label class="row input-row">备注<input type="text" id="note" maxlength="120" value="${html(note)}" placeholder="如少葱、酱分开装"></label>
        <p class="note">到店付款，提交后订单将直接发给后厨。</p>
      </div>
      </div><button id="submitOrder" class="primary"></button>`);
    wireMode();
    $('#note').oninput = ev => { note = ev.target.value; };
    renderBag();
  }
  $('#submitOrder').onclick = submit;
}
$('#checkout').onclick = checkout;
$('#cart').onclick = () => { if ($('#homeView').hidden) goHome(); checkout(); };
function randomId(bytes=16) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(x => x.toString(16).padStart(2,'0')).join('');
}
async function submit() {
  if (submitting) return;
  if (!pending && !cart.size) { closeSheet(); clearFilter(); scrollMenu(); return; }
  if (!pending) {
    const before = JSON.stringify([...cart.values()]);
    if (!await tableReady() || before !== JSON.stringify([...cart.values()])) return;
    pending = { requestId: randomId(), mode:modeDraft.mode, table:modeDraft.table,
      sourceTable, note, items:[...cart.values()] };
  }
  submitting = true;
  $('#sheetContent').inert = true;
  $('#close').disabled = true;
  $('#submitOrder').textContent = '正在提交…';
  const originTable = pending.table || sourceTable;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(),10000);
  let result, error;
  try {
    const res = await guestFetch('/api/orders',{
      method:'POST', headers:{'Content-Type':'application/json','X-Visit-Key':visitKey},
      body:JSON.stringify(pending), signal:controller.signal
    });
    result = await res.json();
    if (!res.ok) error = result.code === 'BAD_ORIGIN'
      ? '页面来源无法确认，订单未提交。请刷新本页或重新扫桌码。'
      : result.error || '订单提交失败，请重试';
    pending = null;
  } catch {
    error = '未收到订单回执，请重试';
  } finally {
    clearTimeout(timeout);
    $('#sheetContent').inert = false;
    $('#close').disabled = false;
    submitting = false;
  }
  if (error) {
    if (result?.code === 'TABLE_UNAVAILABLE') {
      if (modeDraft) {
        modeDraft.error = invalidChoice;
        renderBag();
        renderTableAccess();
      } else closeSheet();
      refreshTables();
      toast(error);
      return;
    }
    if (result?.items) applyMenu(result);
    if (modeDraft && !pending) renderBag();
    else checkout();
    renderTableAccess();
    toast(error); return;
  }
  cart.clear(); note = ''; cartChanges.clear(); $('#toast').hidden = true;
  rememberOrder(result.order, originTable);
  renderTableAccess();
  clearFilter(); renderSummary(); closeSheet();
  openOrder(result.order.id, result.order);
}
function speak(answer) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return toast('当前浏览器不支持朗读');
  if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
  const words = answer.dishes.map(d => d.name + '，' + d.price/100 + '元。' + d.description).join(' ');
  const utter = new SpeechSynthesisUtterance(answer.text + words);
  utter.lang = 'zh-CN'; utter.rate = .95;
  utter.onerror = ev => { if(!/canceled|interrupted/.test(ev.error)) toast('语音暂不可用，请看文字推荐'); };
  speechSynthesis.speak(utter);
}
function renderChat(scroll = false) {
  const history = $('#chatHistory');
  const greet = {text:'想吃点什么？告诉我口味或预算，我来帮你挑。',dishes:dishes.filter(d=>!d.soldOut).slice(0,2)};
  const answers = chats.map(q => window.askMenu(q,dishes));
  history.innerHTML = (chats.length ? chats : ['']).map((q,i) => {
    const answer = answers[i] || greet;
    return `<div class="exchange">${q ? `<p class="bubble me">${html(q)}</p>` : ''}
      <div class="agent-head row"><img src="/logo.svg" width="28" height="28" alt="">陶仙居助手
      <button class="listen row" data-speak="${i}">${icon('voice')}朗读</button></div>
      <p class="bubble">${html(answer.text)}</p>${answer.dishes.map(d => card(d)).join('')}</div>`;
  }).join('');
  $$('[data-speak]').forEach(btn => btn.onclick = () => speak(answers[Number(btn.dataset.speak)] || greet));
  if (scroll) history.scrollTop = history.lastElementChild.offsetTop;
  const {qty,total} = totals();
  $('#chatCheckout').hidden = !qty;
  $('#chatCheckout').textContent = `去结算 · ${qty} 份　${money(total,true)}`;
}
function ask(question) {
  if (!question.trim()) return;
  chats = [...chats.slice(-4),question.trim()];
  $('#question').value = '';
  $('#question').blur();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  renderChat(true);
}
$('#ask').onclick = () => {
  showSheet('ask','问问助手',`<div class="scroll" id="chatHistory" aria-live="polite"></div>
    <div class="examples row">${['推荐一碗面','20 元以内','不辣的面','有啥饮品'].map(q => `<button>${q}</button>`).join('')}</div>
    <form class="row" id="chatForm"><input id="question" type="text" placeholder="问菜名、口味或价格" aria-label="问问菜单" maxlength="120" autocomplete="off" required>
    <button id="send" class="circle" aria-label="发送">${icon('send')}</button></form>
    <button class="primary" id="chatCheckout" hidden></button>`);
  $$('.examples button').forEach(btn => btn.onclick = () => ask(btn.textContent));
  $('#chatForm').onsubmit = ev => { ev.preventDefault(); ask($('#question').value); };
  $('#chatCheckout').onclick = checkout;
  renderChat(true);
};

const states = {new:'待接单',preparing:'制作中',ready:'待取餐',done:'已完成'};
const descriptions = {
  new:'订单已发送给后厨，等待接单。', preparing:'后厨已接单，正在为你制作。', ready:'餐品已备好，请凭取餐号取餐。', done:'本单已完成，谢谢光临。'
};
const formatTime = (when, date=false) => new Date(when).toLocaleString('zh-CN',
  date ? {month:'2-digit',day:'2-digit'} : {hour:'2-digit',minute:'2-digit',hour12:false});
const orderName = o => o.mode === 'dinein' ? '堂食 · ' + o.table + ' 桌' : '打包带走';
function renderOrder(order) {
  if (order.id !== chosenOrder || memo === order.id + order.updatedAt) return;
  memo = order.id + order.updatedAt;
  const events = order.history;
  const current = Object.keys(states).indexOf(order.status);
  const details = (key,value) => `<div class="row detail"><span>${key}</span><b>${html(value)}</b></div>`;
  const steps = [['new','已下单'],['preparing','制作中'],current===3 ? ['done','已完成'] : ['ready','可取餐']];
  $('#orderData').innerHTML = `<div class="row order-number">
      <span class="circle">${icon('bag')}</span>
      <div class="grow"><span class="hint">取餐号</span><div class="row"><strong>${html(order.number)}</strong>
      <button id="copy" aria-label="复制取餐号">${icon('copy')}</button></div></div>
      <span class="tag">${states[order.status]}</span>
    </div>
    <div class="progress stage-${current}">${steps.map(([key,label],i) => {
      const at = events.find(e=>e.status===key)?.at;
      return `<div class="step ${current>=i?'checked':''}"><span>${current>=i?icon('check'):''}</span>
        <b>${label}</b><small>${at ? formatTime(at) : ''}</small></div>`;
    }).join('')}</div>
    <button id="again" class="primary">${icon('bag')}继续点餐</button>
    <section class="panel">
      <h2 class="row">${icon('ticket')}订单明细</h2>
      <div>
        ${details('用餐方式',orderName(order))}
        ${order.items.map(item=>details(html(item.name),`${money(item.price)} × ${item.qty}　${money(item.price*item.qty)}`)).join('')}
        ${order.note ? details('备注',order.note) : ''}
        ${details('到店付款',money(order.total,true))}
      </div>
    </section>
    <div class="row support">
      <img src="/logo.svg" alt="" width="48" height="48">
      <div class="grow"><b>陶仙居</b><p>鱼籽炸酱面</p></div>
      <button id="support" aria-label="问问助手" class="circle">${icon('bot')}</button>
      <button id="history" aria-label="我的订单" class="circle">${icon('ticket')}</button>
    </div>
    <section class="timeline"><div class="handle"></div>
      ${events.slice().reverse().map(e => `<div class="row"><div><b>${formatTime(e.at)}</b><small>${formatTime(e.at,true)}</small></div>
        <span>${icon('check')}</span><p>${descriptions[e.status]}</p></div>`).join('')}
    </section>`;
  $('#again').onclick = goHome;
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(order.number); toast('取餐号已复制'); }
    catch { toast('取餐号 ' + order.number); }
  };
  $('#support').onclick = () => { goHome(); $('#ask').click(); };
  $('#history').onclick = showOrders;
}
function renderOrders() {
  const here = preview?.table || table || sourceTable;
  const rows = visibleOrders().map(o => `<button class="receipt" data-order="${html(o.id)}">
    <span class="row receipt-head">${icon('ticket')}<strong class="grow">${html(o.number)}</strong>
      <span class="status ${html(o.status)}">${states[o.status] || '更新中'}</span></span>
    <small>${html(orderName(o))}　${formatTime(o.createdAt,true)} ${formatTime(o.createdAt)}</small>
    <span class="row receipt-body"><span class="grow">${html(o.dishes)}</span><b>${money(o.total,true)}</b></span>
    <span class="row receipt-foot"><span class="grow">${o.qty ? '共 '+o.qty+' 份' : ''}</span>查看详情${icon('chev')}</span>
  </button>`);
  $('#ordersData').innerHTML = rows.length
    ? `<p class="visit-label">${html(here)} 桌 · 仅显示你本次提交的订单</p>${rows.join('')}`
    : `<div class="empty orders-empty"><span class="circle">${icon('ticket')}</span>
      <h2>本次还没有订单</h2><p>下单后可以在这里查看明细和进度</p>
      <button class="primary" id="startOrdering">去点餐</button></div>`;
}
$('#ordersData').onclick = ev => {
  const target = ev.target.closest('[data-order]');
  if (target) openOrder(target.dataset.order);
  else if (ev.target.closest('#startOrdering')) goHome();
};
function renderNotifications() {
  const orders = ownOrders();
  const events = orders.flatMap(o => (o.history || []).map(e => ({...e, number:o.number})))
    .sort((a,b) => new Date(b.at) - new Date(a.at));
  $('#notices').innerHTML = events.map(e => `<div class="row notification">
    <span class="circle">${icon(e.status==='ready'?'bell':'check')}</span>
    <div class="grow"><div class="row"><b class="grow">${html(e.number)} · ${states[e.status]}</b>
      <time>${formatTime(e.at)}</time></div><p>${descriptions[e.status]}</p></div>
  </div>`).join('') || `<div class="empty">${icon('bell')}暂无订单通知</div>`;
  for (const o of orders) o.seenStatus = o.status;
  updateBell();
  saveVisit();
}
$('#bell').onclick = () => {
  showSheet('notifications','订单通知','<div id="notices" class="scroll" aria-live="polite"></div>');
  renderNotifications();
  if (ownOrders().length) sync();
};
function switchView(view) {
  for (const section of ['homeView','ordersView','orderView']) $('#'+section).hidden = section !== view;
  if (view !== 'orderView') {
    chosenOrder = null;
    $('#orderData').replaceChildren();
  }
  if (view !== 'ordersView') $('#ordersData').replaceChildren();
  $('#toast').hidden = true;
  window.scrollTo(0,0);
  updateNav();
  saveVisit();
  connect();
}
function showOrders() {
  renderOrders();
  switchView('ordersView');
}
function goHome() {
  preview = null;
  updateBell();
  switchView('homeView');
}
$('#ordersBack').onclick = goHome;
$('#orders').onclick = $('#back').onclick = showOrders;
function openOrder(id, order) {
  if (!visibleOrders().some(o=>o.id===id)) {
    goHome();
    toast('本次点餐没有这笔订单');
    return;
  }
  memo = '';
  chosenOrder = id;
  $('#orderData').innerHTML = '<div class="loading">正在读取订单…</div>';
  if (order) renderOrder(order);
  switchView('orderView');
}
function applyMenu(data) {
  if (data.version <= version) return;
  const previous = dishes;
  version = data.version;
  dishes = data.items.filter(d=>d.active !== false);
  if (!dishes.some(d=>d.category===filter)) filter = '';
  const changes = new Map();
  for (const [id,line] of cart.entries()) {
    const dish = dishFor(id);
    const name = previous.find(d=>d.id===id)?.name || '所选菜品';
    if (!dish || dish.soldOut) {
      changes.set(id, name + (dish ? '已售罄' : '已下架') + '，已移出购物袋');
      cart.delete(id);
    } else if (line.price !== dish.price) {
      changes.set(id, name+'单价由 '+money(line.price)+' 改为 '+money(dish.price));
      line.price = dish.price;
    } else if (dish.name !== name) changes.set(id, name+'已更名为'+dish.name);
  }
  if (changes.size) {
    changes.forEach((message,id) => cartChanges.set(id,message));
    if (activeSheet !== 'checkout') toast(changeMessage());
    else if (!submitting) $('#sheetContent .scroll').scrollTop = 0;
  }
  renderMenu(); renderSummary();
  if (activeSheet === 'checkout' && !submitting) renderBag();
  if (activeSheet === 'ask') renderChat();
}
// Keep a single event stream on mobile. While another order is in progress
// we also refresh its status on the existing connection recovery timer.
const watchId = () => chosenOrder || visibleOrders().find(o=>o.status!=='done')?.id || 'menu';
let stream, watched, checking, queued = false;
async function fetchOrder(id, options, key) {
  const res = await guestFetch('/api/orders/'+encodeURIComponent(id), {
    ...options, headers:{'X-Visit-Key':key}
  });
  if ([401,403,404].includes(res.status)) return {id, missing:true};
  if (!res.ok) throw Error();
  return (await res.json()).order;
}
async function sync() {
  // A change signal arriving after the server read but before the response must
  // trigger another read. A page/selection change invalidates the older response.
  if (checking) { queued = true; return; }
  const targets = visibleOrders().filter(o=>o.id===chosenOrder || o.status!=='done');
  const key = preview?.visitKey || visitKey;
  const controller = new AbortController();
  checking = controller;
  const timeout = setTimeout(()=>controller.abort(), 9000);
  try {
    const options = {signal:controller.signal};
    const [res, ...orders] = await Promise.all([
      guestFetch('/api/menu',options),
      ...targets.map(o=>fetchOrder(o.id,options,key))
    ]);
    if (checking !== controller) return;
    if (!res.ok) throw Error();
    const menu = await res.json();
    if (checking !== controller) return;
    applyMenu(menu);
    let changed = false;
    for (const order of orders) {
      const summary = visibleOrders().find(o=>o.id===order.id);
      if (!summary) continue;
      if (order.missing) {
        if (!preview) lastOrders = lastOrders.filter(o=>o.id !== order.id);
        if (chosenOrder === order.id || preview) {
          goHome();
          toast('本次点餐没有这笔订单');
          return;
        }
        changed = true;
        continue;
      }
      if (summary.status !== order.status) {
        Object.assign(summary,orderSummary(order,summary.table));
        changed = true;
      }
      renderOrder(order);
    }
    if (changed) {
      if (!$('#ordersView').hidden) renderOrders();
      if (activeSheet === 'notifications') renderNotifications();
      else { updateBell(); saveVisit(); }
    }
    $('#offline').hidden = true;
    if (watchId() !== watched) connect();
  } catch {
    if (checking === controller) $('#offline').hidden = false;
  } finally {
    clearTimeout(timeout);
    if (checking === controller) {
      checking = null;
      if (queued) { queued = false; sync(); }
    }
  }
}
function disconnect() {
  stream?.close();
  stream = null;
  checking?.abort();
  checking = null;
  queued = false;
}
// EventSource cannot send X-Visit-Key. Read the server's single-line JSON
// events via fetch instead. Older WebViews use the polling timer below.
function guestEvents(path, key) {
  if (typeof window.offlineEventSource === 'function') return new window.offlineEventSource(path, key);
  if (!window.ReadableStream || !window.TextDecoder || !('body' in Response.prototype)) return null;
  const controller = new AbortController();
  const source = new EventTarget();
  let timeout;
  source.readyState = 0;
  source.close = () => {
    clearTimeout(timeout);
    source.readyState = 2;
    controller.abort();
  };
  async function readEvents() {
    const headers = {Accept:'text/event-stream'};
    if (key) headers['X-Visit-Key'] = key;
    timeout = setTimeout(()=>controller.abort(), 10000);
    const res = await guestFetch(path, {headers, signal:controller.signal});
    if (!res.ok || !/^text\/event-stream\b/i.test(res.headers.get('content-type'))) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    if (stream !== source) return;
    source.readyState = 1;
    source.onopen?.();
    while (stream === source) {
      clearTimeout(timeout);
      timeout = setTimeout(()=>controller.abort(), 45000); // Three missed heartbeats.
      const {value, done} = await reader.read();
      if (done || stream !== source) return;
      buffer = (buffer + decoder.decode(value,{stream:true})).replace(/\r\n/g,'\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0,end);
        buffer = buffer.slice(end+2);
        const match = /^event: *(menu|order-changed|tables-changed)\ndata: *(.*)$/.exec(frame);
        if (match) source.dispatchEvent(new MessageEvent(match[1], {data:match[2]}));
      }
    }
  }
  const ended = () => {
    if (stream !== source) return;
    // WebKit may cancel the stream just before pagehide. The recovery timer
    // reconnects and syncs on the next tick if the page is still visible.
    source.close();
  };
  readEvents().then(ended, ended);
  return source;
}
function subscribe() {
  const key = watched === 'menu' ? undefined : preview?.visitKey || visitKey;
  const source = guestEvents('/api/events?id=' + encodeURIComponent(watched), key);
  if (!source) return;
  stream = source;
  source.addEventListener('menu',ev => {
    if (stream !== source) return;
    if (!chosenOrder) $('#offline').hidden = true;
    applyMenu(JSON.parse(ev.data));
  });
  source.onopen = () => {
    if (stream !== source) return;
    if (watched !== 'menu') sync();
    if (!modeDraft?.checking) refreshTables();
  };
  source.addEventListener('tables-changed', () => { if (stream === source) refreshTables(); });
  source.addEventListener('order-changed', () => { if (stream === source) sync(); });
}
function connect() {
  disconnect();
  watched = watchId();
  sync();
  subscribe();
  if (!stream || tableState === 'checking') refreshTables();
}
$('#retry').onclick = connect;
window.addEventListener('online',connect);
window.addEventListener('offline',() => { $('#offline').hidden = false; });
document.addEventListener('visibilitychange', () => {if (!document.hidden) connect();});
window.addEventListener('pagehide',() => { tableRequest?.abort(); disconnect(); });
window.addEventListener('pageshow',ev => {
  if (!ev.persisted) return;
  if (embedded) { connect(); return; }
  // Returning to an earlier scan through browser history is not a reload.
  history.replaceState(null,'');
  location.reload();
});
setInterval(() => {
  if (preview) {
    const current = guestPreview();
    if (current?.visitKey !== preview.visitKey || current.table !== preview.table) {
      if (activeSheet) closeSheet();
      goHome();
      return;
    }
    const changed = current.orders.some((o,i)=>o.id!==preview.orders[i]?.id || o.status!==preview.orders[i]?.status);
    preview = current;
    if (changed && !$('#ordersView').hidden) renderOrders();
  }
  if (document.hidden) return;
  if (watchId() !== watched) connect();
  else {
    if (stream?.readyState === 2) subscribe();
    if ((!stream || stream.readyState !== 1 || tableState === 'error') && !tableRequest) refreshTables();
    if (!stream || stream.readyState !== 1 || !$('#offline').hidden ||
      visibleOrders().some(o=>o.status!=='done' && o.id!==watched)) sync();
  }
}, 2500);
const initialOrder = resumed?.chosenOrder || requestedOrder;
if (initialOrder) openOrder(initialOrder);
else if (resumed?.onOrders) showOrders();
else { saveVisit(); connect(); }
})();

