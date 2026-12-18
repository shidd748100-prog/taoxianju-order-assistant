(() => {
'use strict';
const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const embedded = params.has('embed') && window.parent !== window;
const offline = embedded && !!window.parent.offlineDemo;
if (embedded) document.body.classList.add('embed');
let selected = /^\d{1,4}$/.test(params.get('table')) ? String(+params.get('table')).padStart(2,'0') : '';
if (!embedded && performance.getEntriesByType?.('navigation')[0]?.type === 'reload') {
  selected = history.state?.table || selected;
}
let snapshot, editing, busy = false, events, deleting, toastTimer, epoch = 0;
const current = () => snapshot?.tables.find(t=>t.number === selected);
const endpoint = '/api/admin/tables';
function notice(message) {
  clearTimeout(toastTimer);
  $('#notice').textContent = message;
  $('#notice').hidden = false;
  toastTimer = setTimeout(()=> { $('#notice').hidden = true; }, 3200);
}
async function request(path, method = 'GET', body) {
  const ctrl = new AbortController();
  const timer = setTimeout(()=>ctrl.abort(), 10000);
  try {
    const res = await fetch(path, {method, signal:ctrl.signal, cache:'no-store',
      headers:body ? {'Content-Type':'application/json'} : {}, body:body && JSON.stringify(body)});
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || '桌码操作失败'), {status:res.status, data});
    return data;
  } finally { clearTimeout(timer); }
}
function closeAccess(login, message) {
  ++epoch;
  events?.close();
  snapshot = editing = deleting = null;
  if ($('#confirm').open) $('#confirm').close();
  $('#label').value = $('#search').value = '';
  $('#tables').replaceChildren();
  $('#workspace').hidden = true;
  $('#access').hidden = false;
  $('#login').hidden = !login;
  $('#retry').hidden = login;
  $('#accessText').textContent = message;
  $('#help').hidden = true;
  clearCode();
}
function fail(error) {
  if (error.status === 401 || error.status === 403) {
    closeAccess(true, '请先登录店主后台，再管理桌码。');
  } else if (error.status === 409 && error.data?.tables) {
    render(error.data);
    notice(error.message);
  } else if (snapshot) notice(error.status ? error.message : '连接中断，请刷新核对桌码');
  else closeAccess(false, '未能读取桌码，请检查点单服务。');
}
function clearCode() {
  document.body.classList.remove('has-code');
  $('#matrix').hidden = true;
  $('#matrix').width = 1;
  $('#url').removeAttribute('href');
  $('#url').textContent = '';
  $('#url').hidden = true;
  $('#download').disabled = $('#printBtn').disabled = true;
}
function renderCode() {
  clearCode();
  const row = current();
  if (!row) return;
  const table = row.number, origin = $('#ip').value;
  $('#number').textContent = table;
  const ready = row.active && !!origin && !offline;
  $('#inactive').hidden = ready;
  $('#net').hidden = !row.active || $('#ip').options.length < 2;
  $('#actions').hidden = offline || !row.active;
  $('#tryTable').hidden = !offline || !row.active;
  $('#url').hidden = !ready;
  if (!ready) {
    $('#reason').textContent = !row.active ? '已暂停使用' : offline ? '离线演示' : '暂未连接局域网';
    $('#msg').textContent = !row.active ? '恢复使用后，已打印的桌码仍可扫码点餐。' :
      offline ? '启动门店服务后可保存和打印桌码。' : '请在门店电脑连接无线网络后刷新。';
    return;
  }
  const link = origin+'/?table='+table;
  document.body.classList.add('has-code');
  $('#download').disabled = $('#printBtn').disabled = false;
  const code=new TableQR(-1,0);code.addData(link);code.make();
  const n=code.getModuleCount(), s=12;
  const canvas=$('#matrix');canvas.width=canvas.height=s*(n+8);
  const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);
  c.fillStyle='#000';
  for(let x=0;x<n;x++)for(let y=0;y<n;y++)if(code.isDark(y,x))c.fillRect((x+4)*s,(y+4)*s,s,s);
  canvas.hidden=false;
  $('#url').href=$('#url').textContent=link;
  $('#msg').textContent='微信扫一扫，选好后到店付款';
  $('#printBtn').disabled=$('#download').disabled=false;
}
$('#ip').onchange = renderCode;
$('#printBtn').onclick=()=>window.print();
$('#download').onclick=()=>{
 const out=document.createElement('canvas');out.width=760;out.height=990;
 const c=out.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,760,990);c.fillStyle='#000';c.textAlign='center';
 c.font='bold 40px "Microsoft YaHei",sans-serif';c.fillText('陶仙居鱼籽炸酱面',380,84);
 c.font='bold 55px "Microsoft YaHei",sans-serif';c.fillText($('#number').textContent+' 号桌',380,176);
 const qr=$('#matrix'),size=(qr.width/12)*Math.floor(680*12/qr.width);
 c.imageSmoothingEnabled=false;c.drawImage(qr,(760-size)/2,540-size/2,size,size);
 c.font='34px "Microsoft YaHei",sans-serif';c.fillText('微信扫一扫，选好后到店付款',380,927);
 const a=document.createElement('a');a.download='陶仙居-'+$('#number').textContent+'号桌.png';a.href=out.toDataURL();a.click();
};

const qrIcon='<span class="table-code"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4v4M14 19v2M21 14v1"/></svg></span>';
function renderList() {
  const query = $('#search').value.trim().toLowerCase();
  const list = $('#tables'), frag = document.createDocumentFragment();
  for (const row of snapshot.tables) {
    if (query && !(row.number+'号桌 '+row.label).toLowerCase().includes(query)) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'table-row' + (row.active ? '' : ' paused');
    button.dataset.table = row.number;
    button.setAttribute('aria-pressed', String(selected === row.number));
    button.innerHTML = qrIcon+'<span class="caption"><strong></strong><small></small></span><span class="state"></span>';
    button.querySelector('strong').textContent = row.number + ' 号桌';
    const caption = button.querySelector('small');
    caption.textContent = row.label;
    caption.hidden = !row.label;
    button.querySelector('.state').textContent = row.active ? '使用中' : '已暂停';
    button.title = row.label || row.number + ' 号桌';
    frag.append(button);
  }
  list.replaceChildren(frag);
  $('#noResults').hidden = !!list.childElementCount || !query;
}
function highlight() {
  const list = $('#tables'), item = list.querySelector('[aria-pressed=true]');
  if (!item) return;
  const outer = list.getBoundingClientRect(), box = item.getBoundingClientRect();
  if (box.left < outer.left || box.right > outer.right) list.scrollLeft += box.left-outer.left-5;
  if (box.top < outer.top || box.bottom > outer.bottom) list.scrollTop += box.top-outer.top-5;
}
function buttons() {
  $('#newTable').disabled = busy || !snapshot?.nextNumber;
  $('#saveLabel').disabled = busy || !current() || $('#label').value.trim() === current().label;
  $('#toggleTable').disabled = $('#deleteTable').disabled = $('#label').disabled = busy;
  $('#tables').inert = busy;
}
function render(data, pick, replaceDraft = false) {
  if (snapshot && data.version < snapshot.version) return;
  snapshot = data;
  if (pick) selected = pick;
  if (!current()) selected = data.tables[0]?.number || '';
  if (!embedded) {
    try { history.replaceState({table:selected},''); } catch { /* Some WebViews disable history writes. */ }
  }
  const row = current();
  const count = data.tables.length;
  $('#swipeHint').hidden = count < 4;
  $('#workspace').hidden = false;
  $('#help').hidden = false;
  $('#access').hidden = true;
  $('#details').hidden = !row;
  $('#empty').hidden = !!row;
  $('#count').textContent = '共 '+count+' 桌 · '+data.tables.filter(t=>t.active).length+' 桌使用中';
  $('#sequence').textContent = data.nextNumber ? '下一张为 '+data.nextNumber+' 号桌，已删除的桌号不再使用。' : '桌号已用完，请恢复已暂停的桌码。';
  $('.find').hidden = count <= 6;
  if ($('.find').hidden || pick) $('#search').value = '';
  if (row) {
    if (replaceDraft || editing !== row.number || $('#label').value === $('#label').defaultValue) {
      $('#label').value = row.label;
    }
    $('#label').defaultValue = row.label;
    $('#toggleTable').textContent = row.active ? '暂停使用' : '恢复使用';
  }
  editing = selected;
  renderList();
  renderCode();
  buttons();
  highlight();
}
async function reload() {
  const start = epoch;
  try {
    const data = await request(endpoint);
    if (start !== epoch || busy || data.version === snapshot?.version) return;
    render(data);
  } catch (err) { if (start === epoch) fail(err); }
}
async function change(method, fields = {}, target = selected, version = snapshot?.version) {
  if (busy || !snapshot) return;
  const start = epoch;
  const created = method === 'POST';
  const index = snapshot.tables.findIndex(t=>t.number === target);
  const number = created ? snapshot.nextNumber : target;
  busy = true;
  buttons();
  try {
    const data = await request(endpoint+(created?'':'/'+number),method,{...fields,version});
    if (start !== epoch) return;
    const removed = method === 'DELETE';
    const pick = removed ? data.tables[Math.min(index, data.tables.length-1)]?.number : number;
    render(data,pick,created || removed || fields.label !== undefined);
    const action = created ? '已新建' : removed ? '已删除' : fields.label !== undefined ? '已保存备注' :
      fields.active ? '已恢复使用' : '已暂停使用';
    notice(number+' 号桌'+action);
  } catch (err) {
    if (start === epoch) fail(err);
  } finally {
    busy = false;
    buttons();
    if (snapshot) reload();
  }
}
$('#newTable').onclick = () => change('POST');
$('#search').oninput = renderList;
$('#tables').onclick = e => {
  const btn = e.target.closest('[data-table]');
  if (!btn || busy || btn.dataset.table === selected) return;
  selected = btn.dataset.table;
  render(snapshot);
};
$('#label').oninput = buttons;
$('#edit').onsubmit = e => {
  e.preventDefault();
  if (!$('#saveLabel').disabled) change('PATCH',{label:$('#label').value.trim()});
};
$('#toggleTable').onclick = () => change('PATCH',{active:!current().active});
$('#deleteTable').onclick = () => {
  deleting = {number:selected,version:snapshot.version};
  $('#confirmTitle').textContent = '删除 '+selected+' 号桌的桌码？';
  $('#confirm').showModal();
};
$('#cancelDelete').onclick = () => $('#confirm').close();
$('#confirmDelete').onclick = () => {
  $('#confirm').close();
  if (deleting) change('DELETE',{},deleting.number,deleting.version);
  deleting = null;
};
$('#tryTable').onclick = () => {
  if (offline && current()?.active) window.parent.previewTable(selected);
};
if (embedded) $('#login').onclick = ev => {
  ev.preventDefault();
  window.parent.document.querySelector('#code .close')?.click();
  window.parent.document.querySelector('[data-page=admin]')?.click();
};
function watch() {
  events?.close();
  if (!window.EventSource) return;
  events = new EventSource('/api/admin/events?scope=menu');
  events.addEventListener('tables-changed',reload);
  events.addEventListener('logout',()=>closeAccess(true,'已退出登录，请重新进入店主后台。'));
  events.onopen = reload;
  events.onerror = reload;
}
async function start() {
  const start = ++epoch;
  try {
    const info = await request('/api/info');
    if (!info.loggedIn && info.demo) await request('/api/login','POST',{demo:true});
    const data = await request(endpoint);
    if (start !== epoch) return;
    const bases = new Set([info.url,...(info.urls || [])].filter(Boolean));
    if (!offline && !bases.size && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) bases.add(location.origin);
    $('#ip').replaceChildren();
    for (const base of bases) $('#ip').append(new Option(new URL(base).host,base));
    if (offline) $('#help').textContent = '桌码和订单只在本次演示中有效，刷新后重置。';
    render(data);
    watch();
  } catch (err) { if (start === epoch) fail(err); }
}
$('#retry').onclick = start;
window.addEventListener('storage',e=>{
  if (e.key !== 'txj-staff-session') return;
  if (e.newValue?.startsWith('logout')) closeAccess(true,'已退出登录，请重新进入店主后台。');
  else start();
});
window.addEventListener('online',()=>snapshot ? reload() : start());
window.addEventListener('pagehide',()=>events?.close());
window.addEventListener('pageshow',e=>{ if (e.persisted) start(); });
document.addEventListener('visibilitychange',()=>{ if (!document.hidden && snapshot) reload(); });
setInterval(()=>{ if (!document.hidden && snapshot && events?.readyState !== 1) reload(); },4000);
start();
})();
