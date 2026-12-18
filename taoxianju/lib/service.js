'use strict';

// 真实服务和离线模拟共享接口边界。顾客通过访问凭证认领自己的订单，
// 店内身份只通过外部会话校验器确认，两种凭证不相互替代。
function createService(store, domain, { authenticated, publishOrder, publishMenu, publishTables }) {
  const { publicMenu, publicOrder, placeOrder, advance, saveDish, fail } = domain;

  function requireStaff(session) {
    if (!session || !authenticated(session)) fail(401, 'AUTH_REQUIRED', '请先登录店主后台');
  }
  function ownedOrder(id, visitHash) {
    if (!visitHash) fail(401, 'VISIT_REQUIRED', '缺少有效的本次点单凭证');
    const entry = store.data.orders.find(o => o.id === id && o.visitHash === visitHash);
    if (!entry) fail(404, 'NOT_FOUND', '找不到该订单');
    return publicOrder(entry);
  }
  const menu = () => publicMenu(store);
  const canViewPhoto = (url, session) => store.data.menu.some(item =>
    item.image === url && (item.active || (session && authenticated(session))));

  async function dispatch({ method, route, read, visit, session }) {
    const ok = (data, status = 200) => ({ data, status });
    if (method === 'GET' && route === '/api/menu') return ok(menu());
    if (method === 'GET' && route === '/api/table-default') {
      const first = domain.tableState(store.data).tables.find(row => row.active);
      return ok({ number:first?.number ?? null });
    }
    if (method === 'GET' && route.startsWith('/api/tables/')) {
      return ok(domain.activeTable(store.data, route.slice('/api/tables/'.length)));
    }
    if (method === 'GET' && route.startsWith('/api/orders/')) {
      return ok({ order: ownedOrder(route.slice('/api/orders/'.length), visit()) });
    }
    if (method === 'POST' && route === '/api/orders') {
      const hash = visit();
      const { entry, fresh } = placeOrder(store, await read(), hash);
      const order = publicOrder(entry);
      if (fresh) publishOrder(order);
      return ok({ order }, fresh ? 201 : 200);
    }
    if (route.startsWith('/api/admin/')) {
      requireStaff(session);
      if (method === 'GET' && route === '/api/admin/tables') {
        return ok(domain.tableState(store.data));
      }
      if (method === 'GET' && route === '/api/admin/orders') {
        return ok({ orders: store.data.orders.map(publicOrder) });
      }
      if (method === 'GET' && route === '/api/admin/menu') {
        return ok(publicMenu(store, true));
      }
      // 请求体可能需要较长时间上传。写入前复查会话，防止已退出的请求继续提交。
      if ((method === 'POST' && route === '/api/admin/tables') ||
          (['PATCH','DELETE'].includes(method) && route.startsWith('/api/admin/tables/'))) {
        const body = await read();
        requireStaff(session);
        const number = method === 'POST' ? null : route.slice('/api/admin/tables/'.length);
        const state = domain.saveTables(store, method, number, body);
        publishTables();
        return ok(state, method === 'POST' ? 201 : 200);
      }
      if (method === 'PATCH' && route.startsWith('/api/admin/orders/')) {
        const body = await read();
        requireStaff(session);
        const { order, changed } = advance(store, route.slice('/api/admin/orders/'.length), body.status);
        if (changed) publishOrder(order);
        return ok({ order });
      }
      if ((method === 'POST' && route === '/api/admin/menu') ||
          (method === 'PATCH' && route.startsWith('/api/admin/menu/'))) {
        const body = await read(true);
        requireStaff(session);
        const id = method === 'POST' ? null : route.slice('/api/admin/menu/'.length);
        const saved = saveDish(store, id, body);
        publishMenu(menu());
        return ok(saved, id === null ? 201 : 200);
      }
    }
    fail(404, 'NOT_FOUND', '找不到该接口');
  }
  return { dispatch, menu, ownedOrder, requireStaff, canViewPhoto };
}

module.exports = { createService };
