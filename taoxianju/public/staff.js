(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const app = $('#app'), sheet = $('#sheet');
  const kitchen = document.body.dataset.screen === 'kitchen';
  const compact = new URLSearchParams(location.search).get('compact') === '1';
  const title = kitchen ? '后厨看板' : '菜品管理';
  if (compact) document.body.classList.add('compact');

  const paths = {
    plus: 'M5 12h14M12 5v14',
    exit: 'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m6-13 5 5-5 5m5-5H9',
    edit: 'm14 5 5 5M4 20l5-1L21 7a1.7 1.7 0 0 0 0-2.4L19.4 3A1.7 1.7 0 0 0 17 3L5 15Z',
    menu: 'M3 14a9 9 0 0 1 18 0ZM2 18h20M12 5V3m-1.5 0h3',
    kitchen: 'M5 14a5 5 0 0 1 2-9 5.5 5.5 0 0 1 10 0 5 5 0 0 1 2 9v7H5Zm0 3h14M12 14v-3m-4 3-1-3m9 3 1-3',
    qr: 'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h3v3h4v4m-7-1v1m7-7h.1M17 21h.1',
    speaker: 'M4 9h4l5-5v16l-5-5H4Zm13-1a6 6 0 0 1 0 8m2.8-11a10 10 0 0 1 0 14',
    mute: 'M3 9h4l5-5v16l-5-5H3Zm13 1 5 5m0-5-5 5',
    down: 'M12 3v12m-5-5 5 5 5-5m-14 7v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2',
    up: 'M12 15V3m-5 5 5-5 5 5m-14 9v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2',
    camera: 'M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm12 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    close: 'M6 6l12 12M6 18 18 6',
    search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM16 16l5 5',
    filter: 'M3 5h18M6 12h12M10 19h4',
    check: 'm5 12 4 4L19 6',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 6v6l4 2',
    print: 'M6 8V3h12v5M6 17H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6zm12-3h.1',
    note: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v11l-5 5H6a2 2 0 0 1-2-2zm4 3h8m-8 4h6',
    arrow: 'M5 12h14m-6-6 6 6-6 6'
  };
  const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  const clean = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const price = cents => (cents / 100).toFixed(2).replace(/\.00$/, '');
  const types = {new:'待接单', preparing:'制作中', ready:'待取餐', done:'已完成'};
  const progression = {new:'preparing', preparing:'ready', ready:'done'};
  const actions = {new:'接单制作', preparing:'通知取餐', ready:'确认已取餐'};
  const stock = {all:'全部', active:'在售', sold:'售罄', off:'下架'};
  const stockOf = item => !item.active ? 'off' : item.soldOut ? 'sold' : 'active';
  const tables = order => order.mode === 'takeout' ? '打包' : order.table ? `堂食 · ${order.table} 桌` : '堂食';
  const time = (iso, seconds = false) => {
    const dt = new Date(iso);
    const parts = [dt.getHours(), dt.getMinutes()];
    if (seconds) parts.push(dt.getSeconds());
    return parts.map(n => String(n).padStart(2, '0')).join(':');
  };
  let records = [], filter = kitchen ? 'open' : 'all', category = '', query = '';
  let version = -1, events, timer, toastTimer, active = false, streamed = false;
  let loading = false, rerun = false, epoch = 0;
  const pending = new Set();
  const soundKey = 'txj.kitchen.sound';
  const soundQueue = [];
  let speaking = true, sound = null, playing = null, blocked = '';
  if (kitchen) {
    try { speaking = localStorage.getItem(soundKey) !== 'off'; } catch {}
    window.addEventListener('pagehide', stopAnnouncements);
  }

  function notice(message) {
    const el = $('#notices');
    clearTimeout(toastTimer);
    el.textContent = message;
    toastTimer = setTimeout(() => el.textContent = '', 3500);
  }

  async function request(path, method = 'GET', data) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), data?.imageData ? 30000 : 10000);
    try {
      const res = await fetch('/api/' + path, {
        method, cache:'no-store', signal:controller.signal,
        headers: data ? {'Content-Type':'application/json'} : {},
        body: data ? JSON.stringify(data) : undefined
      });
      const payload = await res.json();
      if (res.status === 401 && active) showLogin();
      if (!res.ok) throw Object.assign(new Error(payload.error || '请求失败，请重试'), payload);
      return payload;
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError || err.name === 'AbortError') {
        throw new Error('未能连接到门店，请检查网络后重试');
      }
      throw err;
    } finally { clearTimeout(timeout); }
  }

  let localDemo = false;
  function showLogin(demo = localDemo) {
    localDemo = demo;
    active = false;
    ++epoch;
    events?.close();
    clearInterval(timer);
    if (sheet.open) sheet.close();
    sheet.replaceChildren();
    version = -1;
    records = [];
    if (kitchen) {
      stopAnnouncements();
      window.receiptPrinter?.close();
    }
    app.innerHTML = `<div class="login-tools"><button type="button" data-theme-toggle></button></div>
    <div class="signin">
      <img src="/logo.svg" width="72" height="72" alt="">
      <p>陶仙居鱼籽炸酱面</p>
      <h1>${title}</h1>
      <form id="login">
        ${demo ? '<p class="hint">本机演示模式，仅此电脑可进入后台。</p>' :
          '<label for="pin">店主管理码</label><input id="pin" type="password" required autocomplete="off" maxlength="12" inputmode="numeric" placeholder="请输入管理码">'}
        <p role="alert" class="error"></p>
        <button class="solid" type="submit">进入${title} ${icon('arrow')}</button>
      </form>
    </div>`;
    $('#login').onsubmit = async e => {
      e.preventDefault();
      const form = e.currentTarget;
      form.querySelector('button').disabled = true;
      try {
        const signIn = request('login','POST',demo ? {demo:true} : {pin:$('#pin').value});
        if (!demo) $('#pin').value = '';
        await signIn;
        openPanel();
        notifyTabs('login');
      } catch (err) {
        form.querySelector('.error').textContent = err.message;
        form.querySelector('button').disabled = false;
      }
    };
  }

  function notifyTabs(action) {
    try { localStorage.setItem('txj-staff-session', action + Date.now()); } catch {}
  }
  window.addEventListener('storage', e => {
    if (e.key === 'txj-staff-session') start();
    if (kitchen && e.key === soundKey) {
      speaking = e.newValue !== 'off';
      if (!speaking) stopAnnouncements();
      renderSpeech();
    }
  });

  async function start() {
    try {
      const info = await request('info');
      localDemo = !!info.demo;
      if (info.loggedIn) { if (!active) openPanel(); }
      else showLogin(info.demo);
    } catch (err) {
      if (!active) showLogin();
      notice(err.message);
    }
  }

  function openPanel() {
    active = true;
    const session = ++epoch;
    const nav = [['admin','menu','菜品管理'], ['kitchen','kitchen','后厨看板'], ['qr.html','qr','桌码管理']];
    app.innerHTML = `<header>
        <div class="identity">
          <img src="/logo.svg" alt="" width="44" height="44">
          <div><b>陶仙居鱼籽炸酱面</b><small id="live">正在连接</small></div>
        </div>
        <nav aria-label="切换工作台">${nav.map(([link,symbol,text]) => `<a href="/${link}" ${text===title?'aria-current="page"':''}>${icon(symbol)}${text}</a>`).join('')}</nav>
        ${compact && !kitchen ? `<button type="button" class="table-link" id="tableManager">${icon('qr',17)}桌码管理</button>` : ''}
        <button type="button" data-theme-toggle></button>
        <button type="button" id="logout" aria-label="退出登录" title="退出登录">${icon('exit')}</button>
      </header>
      <div id="offline" hidden>连接已中断，正在重新连接门店…</div>
      ${kitchen ? '<button type="button" id="sound-unlock" aria-live="polite" hidden></button>' : ''}
      <section class="summary">
        <div class="summary-head">
          <div><small id="sub">${kitchen?'后厨实时收单':'修改后同步到顾客菜单'}</small><h1>${title}</h1></div>
          ${kitchen ? '<button id="announce"></button>' : `<button id="add">${icon('plus')}新增菜品</button>`}
        </div>
        <div class="filters" id="filters" aria-label="状态筛选"></div>
      </section>
      ${kitchen ? '' : `<div class="searchbar">
        ${icon('search',22)}<input id="search" type="search" aria-label="搜索菜品" placeholder="搜索菜名或分类" value="${clean(query)}">
        <label class="category"><span id="category-label">全部分类</span><i>${icon('filter')}</i><select id="category" aria-label="选择分类"></select></label>
      </div>`}
      <section id="list" class="${kitchen?'orders':'products'}" aria-label="${kitchen?'订单':'菜品'}列表">
        <p class="opening">正在同步…</p>
      </section>`;
    if ($('#tableManager')) $('#tableManager').onclick = () => {
      if (window.parent !== window && window.parent.document.querySelector('#qr')) window.parent.document.querySelector('#qr').click();
      else window.location.assign('/qr.html');
    };
    $('#logout').onclick = async () => {
      try {
        await request('logout','POST');
        showLogin();
        notifyTabs('logout');
        await start();
      } catch (err) { notice(err.message); }
    };
    if (kitchen) {
      $('#announce').onclick = toggleSpeech;
      $('#sound-unlock').onclick = () => {
        blocked = '';
        renderSpeech();
        playNext(true);
      };
      renderSpeech();
      refreshClock();
    } else {
      $('#search').oninput = e => { query=e.target.value; renderList(); };
      $('#category').onchange = e => { category=e.target.value; render(); };
      $('#add').onclick = () => edit();
    }
    $('#filters').onclick = e => {
      const button = e.target.closest('[data-filter]');
      if (button) { filter = button.dataset.filter; render(); }
    };
    $('#list').onclick = onListClick;
    renderFilters();
    streamed = false;
    refresh();
    if (window.EventSource) {
      events = new EventSource(kitchen ? '/api/admin/events' : '/api/admin/events?scope=menu');
      events.addEventListener('logout', () => {
        if (session === epoch) showLogin();
      });
      events.onopen = () => {
        if (session !== epoch) return;
        streamed = true;
        refresh();
      };
      events.onerror = () => {
        if (session !== epoch) return;
        streamed = false;
        setNetwork(false);
      };
      events.addEventListener(kitchen ? 'order' : 'menu', event => {
        if (session !== epoch) return;
        const data = JSON.parse(event.data);
        if (kitchen) {
          if (applyOrder(data.order)) alertOrder(data.order);
        } else if (data.version !== version) refresh();
      });
    }
    let tick = 0;
    timer = setInterval(() => {
      if (kitchen) refreshClock();
      if (++tick % (streamed ? 30 : 3) === 0) refresh();
    }, 1000);
  }

  function setNetwork(online) {
    if (!active) return;
    $('#offline').hidden = online;
    $('#live').className = online ? 'online' : '';
    $('#live').textContent = online ? (streamed ? '实时同步中' : '定时同步中') : '等待连接';
  }

  async function refresh() {
    if (!active) return;
    if (loading) { rerun = true; return; }
    loading = true;
    const session = epoch;
    try {
      const data = await request(kitchen ? 'admin/orders' : 'admin/menu');
      if (session !== epoch) return;
      setNetwork(true);
      if (kitchen) {
        // An event may have advanced a ticket while the snapshot was in flight.
        // The initial snapshot is history. Subsequent snapshots can contain several
        // missed orders. Apply them through the same deduplication path as SSE.
        const arrivals = [];
        for (const order of data.orders) {
          if (applyOrder(order, false) && version !== -1) arrivals.push(order);
        }
        version = 0;
        render();
        for (const order of arrivals.reverse()) alertOrder(order);
      } else applyMenu(data);
    } catch {
      if (session === epoch) setNetwork(false);
    } finally {
      loading = false;
      if (rerun) { rerun=false; refresh(); }
    }
  }

  function applyMenu(data) {
    if (data.version < version) return;
    version=data.version;
    records=data.items;
    render();
  }

  function applyOrder(order, display = true) {
    const i=records.findIndex(r => r.id===order.id);
    if (i<0) records.push(order);
    else if (records[i].updatedAt <= order.updatedAt &&
      Object.keys(types).indexOf(order.status) >= Object.keys(types).indexOf(records[i].status)) records[i]=order;
    if (order.status !== 'new' && soundQueue.length) {
      // If a blocked ticket has already been handled, don't announce it on unlock.
      const index=soundQueue.indexOf(order.id);
      if (index!==-1) {
        soundQueue.splice(index,1);
        if (!soundQueue.length) blocked='';
        renderSpeech();
      }
    }
    if (display) render();
    return i<0 && order.status==='new';
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) active ? refresh() : start();
  });
  window.addEventListener('online',refresh);

  function matches(item,f) {
    if (kitchen) return f==='open' ? item.status !=='done' : item.status===f;
    return f==='all' || f===stockOf(item);
  }

  function renderFilters() {
    const states=kitchen ? {open:'进行中', ...types} : stock;
    $('#filters').innerHTML = Object.entries(states).map(([key,name]) =>
      `<button data-filter="${key}" aria-pressed="${filter===key}">${name}<strong>${records.filter(item=>matches(item,key)).length}</strong></button>`
    ).join('');
  }

  function render() {
    if (!active) return;
    renderFilters();
    if (!kitchen) {
      const categories=[...new Set(records.map(i=>i.category))];
      if (!categories.includes(category)) category='';
      $('#category').innerHTML='<option value="">全部分类</option>'+categories.map(c=>`<option>${clean(c)}</option>`).join('');
      $('#category').value=category;
      $('#category-label').textContent=category || '全部分类';
    }
    renderList();
  }

  function renderList() {
    let shown=records.filter(r=>matches(r,filter));
    if (!kitchen) {
      shown=shown.filter(i => (!category || category===i.category) &&
        (i.name+' '+i.category).toLowerCase().includes(query.trim().toLowerCase()));
    } else {
      // Work the oldest open ticket first. Recent completed orders come first in history.
      shown.sort((a,b)=> filter==='done' ? b.updatedAt.localeCompare(a.updatedAt) : a.createdAt.localeCompare(b.createdAt));
    }
    const list=$('#list');
    if (!shown.length) {
      const empty = kitchen
        ? (filter==='open' ? '等待顾客下单' : '暂无'+types[filter]+'订单')
        : (query || category ? '没有符合条件的菜品' : '暂无'+(filter==='all'?'':stock[filter])+'菜品');
      list.innerHTML=`<div class="empty">
        ${icon(kitchen?'kitchen':'menu',44)}
        <h2>${empty}</h2>
        ${kitchen && filter==='open' ? `<p>顾客提交订单后，这里会自动显示新单。</p>
          ${compact ? '' : `<a class="solid" href="/qr.html">${icon('qr')} 桌码管理</a>`}` : ''}
        ${(!kitchen && (query || category)) ? '<button class="solid" data-action="reset">清空筛选</button>' : ''}
      </div>`;
      return;
    }
    list.innerHTML=shown.map(kitchen ? orderCard : menuCard).join('');
  }

  function menuCard(item) {
    const {id,name,image,category,description,active,soldOut}=item;
    const status = stockOf(item);
    const disabled = pending.has(id) ? 'disabled' : '';
    return `<article class="dish ${status}" data-id="${clean(id)}">
      <button class="photo-link" data-action="photo" aria-label="更换${clean(name)}的菜品图片" title="更换菜品图片" ${disabled}>
        <img src="${clean(image || '/logo.svg')}" alt="" width="68" height="68"><span>${icon('camera',15)}</span>
      </button>
      <div class="name"><h2>${clean(name)}</h2><small>${clean(category)}${description?' · '+clean(description):''}</small></div>
      <button class="price" data-action="edit" aria-label="修改${clean(name)}价格" ${disabled}>¥${price(item.price)}</button>
      <span class="tag">${stock[status]}</span>
      <div class="commands">
        <button data-action="edit" ${disabled}>${icon('edit',17)}编辑</button>
        <button data-action="toggle" ${disabled}>${icon(active?'down':'up',17)}${active?'下架':'上架'}</button>
        ${active ? `<button data-action="stock" class="${soldOut?'solid':'light'}" ${disabled}>${soldOut?'恢复供应':'标记售罄'}</button>` : ''}
      </div>
    </article>`;
  }

  function lines(order) {
    return `<ul>${order.items.map(i=>`<li><b>${clean(i.name)}</b><strong>× ${i.qty}</strong></li>`).join('')}</ul>
      ${order.note ? `<p class="note">${icon('note',18)}<b>备注　${clean(order.note)}</b></p>` : ''}`;
  }

  function orderCard(order) {
    const {status,id,createdAt,number,total,items}=order;
    const dt=new Date(createdAt);
    const today=dt.toDateString()===new Date().toDateString();
    const step=Object.keys(types).indexOf(status);
    return `<article data-id="${clean(id)}" class="order ${status}">
      <div class="row"><strong class="number">${clean(number)}</strong><span class="tag">${types[status]}</span></div>
      <div class="row context"><b>${clean(tables(order))}</b><small>${icon('clock',16)}${today?'':(dt.getMonth()+1)+'/'+dt.getDate()+' ' }${time(createdAt,true)}</small></div>
      ${lines(order)}
      <div class="row total"><small>共 ${items.reduce((s,i)=>s+i.qty,0)} 件</small><strong>¥${price(total)}</strong></div>
      <div class="steps" aria-hidden="true">${Object.values(types).map((name,i)=>`<span class="${i<=step?'filled':''}"><i>${i<=step?icon('check',12):''}</i>${name}</span>`).join('')}</div>
      <div class="buttons">
        <button class="light" data-action="print" aria-label="打印 ${clean(number)} 小票" title="打印小票">${icon('print')}${status==='done'?'打印小票':''}</button>
        ${actions[status]?`<button class="solid" data-action="advance" data-next="${progression[status]}" ${pending.has(id)?'disabled':''}>${actions[status]}${icon('arrow')}</button>`:''}
      </div>
    </article>`;
  }

  function printOrder(order) {
    if (!window.receiptPrinter) return notice('小票模块未加载，请刷新后厨看板重试');
    window.receiptPrinter.open(order);
  }

  function refreshClock() {
    const dt=new Date();
    $('#sub').textContent=`${dt.getMonth()+1} 月 ${dt.getDate()} 日　${time(dt,true)}`;
  }

  function toggleSpeech() {
    speaking = !speaking;
    try { localStorage.setItem(soundKey,speaking ? 'on' : 'off'); } catch {}
    if (!speaking) stopAnnouncements();
    renderSpeech();
  }

  function renderSpeech() {
    const toggle = $('#announce'), unlock = $('#sound-unlock');
    if (!toggle) return;
    toggle.setAttribute('aria-pressed',String(speaking));
    toggle.title = speaking ? '关闭新单播报' : '开启新单播报';
    toggle.innerHTML = speaking ? icon('speaker')+'播报已开' : icon('mute')+'开启播报';
    unlock.hidden = !speaking || !blocked || !soundQueue.length;
    if (!unlock.hidden) {
      toggle.innerHTML = icon('mute')+'关闭播报';
      unlock.innerHTML = icon('speaker') + '<span>' + blocked + ' · ' + soundQueue.length + ' 单待播</span>';
    }
  }

  function alertOrder(order) {
    notice('收到新单 '+order.number+'，'+tables(order));
    if (!speaking) return;
    soundQueue.push(order.id);
    if (blocked) renderSpeech();
    else playNext();
  }

  function detachAudio() {
    if (!sound) return;
    sound.onended = sound.onerror = sound.onplaying = null;
    sound.pause();
  }

  function stopAnnouncements() {
    soundQueue.length = 0;
    blocked = '';
    const last = playing;
    playing = null;
    clearTimeout(last?.timeout);
    detachAudio();
    if (last?.voice) window.speechSynthesis?.cancel();
  }

  // Keep a single audio element for mobile browsers that grant permission per
  // element. Only one order can own it, even during a burst after reconnection.
  function playNext(userGesture = false) {
    if (!active || !speaking || playing || blocked || !soundQueue.length) return;
    const job = playing = {id:soundQueue.shift(), started:false};
    const current = () => playing === job;
    function finish() {
      if (!current()) return;
      clearTimeout(job.timeout);
      playing = null;
      detachAudio();
      playNext();
    }
    function started() {
      if (!current() || job.started) return;
      job.started = true;
      clearTimeout(job.timeout);
      // Some mobile engines omit the ended event after an audio interruption.
      job.timeout = setTimeout(finish,8000);
    }
    function waitForTap(message) {
      if (!current()) return;
      if (job.started) return finish();
      clearTimeout(job.timeout);
      playing = null;
      detachAudio();
      if (job.voice) window.speechSynthesis?.cancel();
      if (records.some(r=>r.id===job.id && r.status==='new')) soundQueue.unshift(job.id);
      blocked = soundQueue.length ? message : '';
      renderSpeech();
    }
    const unlock = () => waitForTap('点击启用声音');
    const retry = () => waitForTap('播放失败，点击重试');
    function fallback(error) {
      if (!current() || job.voice) return;
      if (job.started) return finish();
      if (error?.name === 'NotAllowedError' && !userGesture) return unlock();
      detachAudio();
      sound = null;
      if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return retry();
      const voice = job.voice = new SpeechSynthesisUtterance('来单了');
      voice.lang = 'zh-CN';
      voice.onstart = started;
      voice.onend = finish;
      voice.onerror = e => e.error === 'not-allowed' ? unlock() : retry();
      clearTimeout(job.timeout);
      job.timeout = setTimeout(unlock,5000);
      try { window.speechSynthesis.speak(voice); } catch { retry(); }
    }
    job.timeout = setTimeout(fallback,6000);
    try {
      if (!sound) sound = new Audio('/new-order.wav');
      if (sound.currentTime > 0) sound.currentTime = 0;
      sound.onplaying = started;
      sound.onended = finish;
      sound.onerror = fallback;
      sound.play()?.then(() => { if (!job.voice) started(); }, fallback);
    } catch (error) { fallback(error); }
  }

  async function saveMenu(id,patch,originalVersion) {
    try {
      const data=await request('admin/menu'+(id?'/'+encodeURIComponent(id):''),id?'PATCH':'POST',
        {...patch,version:originalVersion});
      if (active) applyMenu(data);
    } catch (err) {
      if (err.code==='VERSION_CONFLICT' && active) applyMenu(err);
      throw err;
    }
  }

  async function onListClick(e) {
    const button=e.target.closest('[data-action]');
    if (!button) return;
    const action=button.dataset.action;
    if (action==='reset') {
      category=query=$('#search').value='';
      filter='all'; render(); return;
    }
    const id=button.closest('article').dataset.id;
    const item=records.find(i=>i.id===id);
    if (!item || pending.has(id)) return;
    if (action==='edit' || action==='photo') return edit(item,action==='photo');
    if (action==='print') return printOrder(item);
    pending.add(id);
    button.disabled=true;
    try {
      if (action==='advance') {
        const data=await request('admin/orders/'+encodeURIComponent(id),'PATCH',{status:button.dataset.next});
        if (active) applyOrder(data.order);
        notice(item.number+' · '+types[data.order.status]);
      } else if (action==='stock') {
        await saveMenu(id,{soldOut:!item.soldOut},version);
        notice(item.name + (item.soldOut?'已恢复供应':'已售罄'));
      } else if (action==='toggle') {
        await saveMenu(id,{active:!item.active},version);
        notice(item.name + (item.active ? '已下架' : '已上架'));
      }
    } catch (err) { notice(err.message); refresh(); }
    finally {
      pending.delete(id);
      if (active) renderList();
    }
  }

  // Decode in the browser so phone EXIF orientation is applied before drawing.
  // Only a fresh, flattened JPEG is sent, without the original photo metadata.
  async function compressPhoto(file) {
    const unsupported = '无法读取这张照片，请改用 JPG、PNG 或 WebP';
    if (file.size > 32 * 1024 * 1024) throw new Error('原图超过 32 MB，请换一张小一些的照片');
    if (!file.size || /svg/i.test(file.type) || /\.svgz?$/i.test(file.name)) throw new Error(unsupported);
    const src = URL.createObjectURL(file);
    const photo = new Image();
    const canvas = document.createElement('canvas');
    let timeout;
    try {
      await new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('读取照片超时，请换一张小一些的照片')), 20000);
        photo.onload = resolve;
        photo.onerror = () => reject(new Error(unsupported));
        photo.src = src;
      });
      const w = photo.naturalWidth, h = photo.naturalHeight;
      if (!w || !h) throw new Error(unsupported);
      if (w * h > 80000000) throw new Error('图片分辨率过高，请换一张较小的照片');
      const scale = Math.min(1, 1400 / Math.max(w, h));
      const width = canvas.width = Math.max(1, Math.round(w * scale));
      const height = canvas.height = Math.max(1, Math.round(h * scale));
      const context = canvas.getContext('2d', {alpha:false});
      if (!context) throw new Error('设备无法处理照片，请换一张小图或更换浏览器');
      context.imageSmoothingQuality = 'high';
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(photo, 0, 0, width, height);
      for (const quality of [.9, .8, .68, .55]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob?.size || blob.type !== 'image/jpeg') throw new Error('图片压缩失败，请重新选择照片');
        if (blob.size > 2 * 1024 * 1024) continue;
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error(unsupported));
          reader.readAsDataURL(blob);
        });
        return {data, width, height, kb:Math.ceil(blob.size / 1024)};
      }
      throw new Error('压缩后仍超过 2 MB，请换一张较小的照片');
    } finally {
      clearTimeout(timeout);
      URL.revokeObjectURL(src);
      photo.removeAttribute('src');
      canvas.width = canvas.height = 0;
    }
  }

  function setupPhotoPicker(form, original) {
    const preview = $('#photo-preview'), reset = $('#photo-reset'), status = $('#photo-status');
    const label = $('#upload-label'), submit = form.querySelector('[type=submit]');
    const radios = [...form.querySelectorAll('.pics input')];
    const originalOption = radios.find(r => r.value === original);
    let generation = 0, imageData = '', path = original;
    function show(message, error = false) {
      status.textContent = message;
      status.classList.toggle('failed', error);
      reset.hidden = !imageData && path === original && !error;
      label.textContent = imageData || path.startsWith('/images/uploads-') ? '更换实拍图' : '上传实拍图';
      submit.disabled = error || form.dataset.conflict === 'true';
    }
    function choose(radio) {
      ++generation;
      imageData = '';
      path = radio.value;
      radio.checked = true;
      preview.src = radio.nextElementSibling.src;
      show(path === original ? '原图不超过 32 MB，保存时自动压缩' : '已选用下方图片');
    }
    reset.onclick = () => choose(originalOption);
    for (const radio of radios) radio.onclick = () => choose(radio);
    async function upload(event) {
      const input = event.currentTarget;
      const file = input.files[0];
      if (!file) return;
      input.value = '';
      const task = ++generation;
      status.classList.remove('failed');
      status.textContent = '正在处理照片…';
      submit.disabled = true;
      reset.hidden = false;
      try {
        const photo = await compressPhoto(file);
        if (task !== generation || !form.isConnected || !sheet.open) return;
        imageData = photo.data;
        preview.src = imageData;
        for (const radio of radios) radio.checked = false;
        show(`${photo.width} × ${photo.height} · ${photo.kb} KB，保存后生效`);
      } catch (err) {
        if (task !== generation || !form.isConnected || !sheet.open) return;
        show(/[\u4e00-\u9fff]/.test(err.message) ? err.message : '图片处理失败，请换一张照片', true);
      }
    }
    $('#dish-file').onchange = $('#dish-camera').onchange = upload;
    return () => imageData ? {imageData} : {image:path};
  }

  function edit(item={},focusPhoto=false) {
    const openedVersion=version;
    const categories=[...new Set(records.map(i=>i.category))];
    const name=item.name||'';
    const image=item.image||'';
    // Built-in choices stay available after a photographed dish replaces its sample.
    const examples={roe:'鱼籽炸酱面', classic:'老北京炸酱面', beef:'红烧牛肉面', sesame:'麻酱凉面',
      cucumber:'拍黄瓜', egg:'卤蛋', tofu:'香酥豆腐', plum:'酸梅汤', soy:'豆浆'};
    const pictures=new Map([['','默认图']]);
    if (image) pictures.set(image, name);
    for (const [id,dishName] of Object.entries(examples)) pictures.set('/images/'+id+'.webp',dishName);
    for (const dish of records) if (dish.image && !pictures.has(dish.image)) pictures.set(dish.image,dish.name);
    sheet.innerHTML=`<form id="editor">
      <div class="row"><h2 id="sheet-title">${name?'编辑菜品':'新增菜品'}</h2><button type="button" id="close" aria-label="关闭">${icon('close')}</button></div>
      <label>菜品名称<input id="dish-name" value="${clean(name)}" required maxlength="32" placeholder="输入菜名"></label>
      <div class="twins">
        <label>价格（元）<input id="dish-price" inputmode="decimal" required value="${item.price?price(item.price):''}" maxlength="7" placeholder="0.00"></label>
        <label>分类<input id="dish-category" list="categories" maxlength="16" value="${clean(item.category||category||categories[0]||'')}" required placeholder="选择或输入分类"></label>
        <datalist id="categories">${categories.map(c=>`<option value="${clean(c)}"></option>`).join('')}</datalist>
      </div>
      <label>介绍<textarea id="description" rows="2" maxlength="120" placeholder="食材、做法或口味">${clean(item.description)}</textarea></label>
      <label>口味标签<input id="tags" value="${clean((item.tags||[]).join('，'))}" placeholder="用逗号分隔，如 微辣，牛肉"></label>
      <fieldset class="photo-picker"><legend>菜品图片</legend>
        <div class="photo-tools">
          <img src="${clean(image||'/logo.svg')}" id="photo-preview" alt="菜品图预览" width="78" height="78">
          <div class="photo-options">
            <div class="photo-actions">
              <label class="upload-choice">${icon('up',17)}<span id="upload-label">${image.startsWith('/images/uploads-')?'更换实拍图':'上传实拍图'}</span>
                <input id="dish-file" type="file" accept="image/*">
              </label>
              <label class="upload-choice capture">${icon('camera',18)}拍照
                <input id="dish-camera" type="file" accept="image/*" capture="environment">
              </label>
            </div>
            <p id="photo-status" role="status">原图不超过 32 MB，保存时自动压缩</p>
          </div>
        </div>
        <div class="row photo-choices"><small>也可选择下方图片</small>
          <button type="button" id="photo-reset" hidden>${name?'恢复原图':'恢复默认图'}</button>
        </div>
        <div class="pics">${[...pictures].map(([src,alt])=>`<label title="${clean(alt)}">
          <input type="radio" name="image" value="${clean(src)}" ${image===src?'checked':''}>
          <img src="${clean(src||'/logo.svg')}" width="50" height="50" alt="${clean(alt)}"></label>`).join('')}
        </div>
      </fieldset>
      <div class="flags">
        <label><input type="checkbox" id="active" ${item.active!==false?'checked':''}>上架展示</label>
        <label><input type="checkbox" id="soldout" ${item.soldOut?'checked':''}>标记售罄</label>
      </div>
      <p class="error" role="alert"></p>
      <button class="solid" type="submit">${name?'保存修改':'添加菜品'}</button>
    </form>`;
    const form=$('#editor');
    const selection=setupPhotoPicker(form,image);
    const submit=form.querySelector('[type=submit]');
    const buttonLabel=submit.textContent;
    let saving=false;
    function setSaving(busy) {
      saving=busy;
      form.setAttribute('aria-busy',String(busy));
      form.querySelectorAll('input,button,textarea').forEach(control=>control.disabled=busy);
      submit.textContent=busy?'正在保存…':buttonLabel;
    }
    sheet.oncancel=e=>{ if (saving) e.preventDefault(); };
    sheet.onclose=()=>{
      if (!sheet.open && form.isConnected) {
        sheet.replaceChildren();
        sheet.oncancel=sheet.onclose=null;
      }
    };
    $('#close').onclick=()=>sheet.close();
    sheet.showModal();
    sheet.scrollTop=0;
    if (focusPhoto) {
      $('#dish-file').focus({preventScroll:true});
      $('.photo-picker').scrollIntoView({block:'center'});
    }
    form.onsubmit=async e=>{
      e.preventDefault();
      if (submit.disabled || saving) return;
      const errMsg=form.querySelector('.error');
      errMsg.textContent='';
      const value=$('#dish-price').value.trim();
      const [yuan,penny='']=value.split('.');
      const cents=Number(yuan)*100+Number(penny.padEnd(2,'0'));
      if (!/^\d{1,4}(\.\d{1,2})?$/.test(value) || cents<1) {
        errMsg.textContent='价格请输入 0.01 至 9999.99 元，保留两位以内小数';
        $('#dish-price').focus();
        return;
      }
      setSaving(true);
      try {
        await saveMenu(item.id,{
          name:$('#dish-name').value.trim(), category:$('#dish-category').value.trim(), price:cents,
          description:$('#description').value.trim(),tags:$('#tags').value.split(/[,，、]/).map(t=>t.trim()).filter(Boolean),
          ...selection(),active:$('#active').checked, soldOut:$('#soldout').checked
        },openedVersion);
        if (form.isConnected) sheet.close();
        if (!item.id && active) {
          category=query=$('#search').value='';
          filter='all'; render();
          $('#list').lastElementChild?.scrollIntoView({block:'nearest'});
        }
        notice(name ? '菜品已更新' : '菜品已添加');
      } catch (err) {
        setSaving(false);
        if (err.code==='VERSION_CONFLICT') {
          form.dataset.conflict='true';
          submit.disabled=true;
          errMsg.textContent='菜单已有新修改，请关闭后重新编辑';
        } else {
          errMsg.textContent=err.message;
        }
        errMsg.scrollIntoView({block:'nearest'});
      }
    };
  }

  start();
})();
