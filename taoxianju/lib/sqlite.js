'use strict';

// SQLite 仅在 Node 服务进程中打开。订单明细、进度和成交价格均与当前菜单解耦。
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');

const SCHEMA = `
  CREATE TABLE store_meta (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    revision INTEGER NOT NULL CHECK(revision > 0),
    menu_version INTEGER NOT NULL CHECK(menu_version > 0),
    table_version INTEGER CHECK(table_version > 0),
    next_table TEXT,
    has_pin INTEGER NOT NULL CHECK(has_pin IN (0,1))
  ) STRICT;
  CREATE TABLE admin_auth (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    salt TEXT NOT NULL CHECK(length(salt) = 32),
    pin_hash TEXT NOT NULL CHECK(length(pin_hash) = 128)
  ) STRICT;
  CREATE TABLE menu_items (
    id TEXT PRIMARY KEY, position INTEGER NOT NULL,
    name TEXT NOT NULL, category TEXT NOT NULL,
    price_fen INTEGER NOT NULL CHECK(price_fen BETWEEN 1 AND 999999),
    description TEXT NOT NULL, tags_json TEXT NOT NULL CHECK(json_valid(tags_json) AND json_type(tags_json) = 'array'),
    image TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
    sold_out INTEGER NOT NULL CHECK(sold_out IN (0,1))
  ) STRICT;
  CREATE TABLE dining_tables (
    number TEXT PRIMARY KEY, label TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1))
  ) STRICT;
  CREATE TABLE orders (
    id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE,
    number TEXT NOT NULL UNIQUE, request_id TEXT NOT NULL UNIQUE, visit_hash TEXT,
    mode TEXT NOT NULL CHECK(mode IN ('dinein','takeout')),
    table_snapshot TEXT NOT NULL, source_table TEXT, selected_table TEXT,
    note TEXT NOT NULL, total_fen INTEGER NOT NULL CHECK(total_fen > 0),
    status TEXT NOT NULL CHECK(status IN ('new','preparing','ready','done')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK((source_table IS NULL) = (selected_table IS NULL))
  ) STRICT;
  CREATE INDEX orders_queue ON orders(status, seq);
  CREATE INDEX orders_visit ON orders(visit_hash, seq);
  CREATE TABLE order_items (
    order_id TEXT NOT NULL REFERENCES orders(id), line_no INTEGER NOT NULL,
    dish_id TEXT NOT NULL, name TEXT NOT NULL,
    price_fen INTEGER NOT NULL CHECK(price_fen BETWEEN 1 AND 999999),
    qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 99),
    PRIMARY KEY(order_id, line_no), UNIQUE(order_id, dish_id)
  ) STRICT;
  CREATE TABLE order_events (
    order_id TEXT NOT NULL REFERENCES orders(id), step INTEGER NOT NULL CHECK(step BETWEEN 0 AND 3),
    status TEXT NOT NULL CHECK(status IN ('new','preparing','ready','done')),
    at TEXT NOT NULL, PRIMARY KEY(order_id, step), UNIQUE(order_id, status)
  ) STRICT;
  PRAGMA user_version = 1;
`;

function load(db) {
  const meta = db.prepare('SELECT * FROM store_meta WHERE id=1').get();
  const auth = db.prepare('SELECT salt,pin_hash AS hash FROM admin_auth').get();
  if (!meta || meta.has_pin !== Number(!!auth)) throw new Error('门店管理配置缺失，请核对备份');
  const menu = db.prepare('SELECT * FROM menu_items ORDER BY position').all().map(item => ({
    id:item.id, name:item.name, category:item.category, price:item.price_fen, description:item.description,
    tags:JSON.parse(item.tags_json), image:item.image, soldOut:!!item.sold_out, active:!!item.active
  }));
  const orders = db.prepare('SELECT * FROM orders ORDER BY seq DESC').all().map(row => ({
    id:row.id, number:row.number, requestId:row.request_id,
    ...(row.visit_hash == null ? {} : { visitHash:row.visit_hash }),
    ...(row.source_table == null ? {} : { requestTables:{selected:row.selected_table, source:row.source_table} }),
    mode:row.mode, table:row.table_snapshot, note:row.note, items:[], total:row.total_fen,
    status:row.status, createdAt:row.created_at, updatedAt:row.updated_at, history:[]
  }));
  const byId = new Map(orders.map(order => [order.id,order]));
  for (const item of db.prepare('SELECT * FROM order_items ORDER BY order_id, line_no').iterate()) {
    byId.get(item.order_id).items.push({id:item.dish_id, name:item.name, qty:item.qty, price:item.price_fen});
  }
  for (const evt of db.prepare('SELECT * FROM order_events ORDER BY order_id, step').iterate()) {
    byId.get(evt.order_id).history.push({status:evt.status, at:evt.at});
  }
  const data = { version:meta.menu_version, menu, orders };
  if (auth) data.adminAuth = {...auth};
  // 服务入口会在旧 JSON 首次迁移时补齐桌号。独立使用存储层也允许没有桌码的快照。
  if (meta.table_version !== null) {
    const tables = db.prepare('SELECT * FROM dining_tables ORDER BY CAST(number AS INTEGER)').all()
      .map(t => ({number:t.number, label:t.label, active:!!t.active}));
    data.tableState = { tables, version:meta.table_version, nextNumber:meta.next_table };
  }
  return { data, revision:meta.revision };
}

function writeOrders(db, before, after) {
  if (before === after) return;
  // 仅允许在列表前端追加新单、在已有订单末尾追加进度。禁止重写已成交的菜名和单价。
  const added = after.length - before.length;
  if (added < 0) throw new Error('不能删除历史订单');
  const event = db.prepare('INSERT INTO order_events(order_id,step,status,at) VALUES (?,?,?,?)');
  if (added) {
    const order = db.prepare(`INSERT INTO orders(id,seq,number,request_id,visit_hash,mode,table_snapshot,
      source_table,selected_table,note,total_fen,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const line = db.prepare('INSERT INTO order_items(order_id,line_no,dish_id,name,price_fen,qty) VALUES (?,?,?,?,?,?)');
    for (let i = 0; i < added; ++i) {
      const o = after[i];
      order.run(o.id,after.length-i,o.number,o.requestId,o.visitHash ?? null,o.mode,o.table,
        o.requestTables?.source ?? null,o.requestTables?.selected ?? null,o.note,o.total,o.status,o.createdAt,o.updatedAt);
      o.items.forEach((item,n) => line.run(o.id,n,item.id,item.name,item.price,item.qty));
      o.history.forEach((e,n) => event.run(o.id,n,e.status,e.at));
    }
  }
  for (let i = 0; i < before.length; ++i) {
    const prev = before[i], o = after[i+added];
    if (prev === o) continue;
    const unchanged = {...o, status:prev.status, updatedAt:prev.updatedAt, history:o.history.slice(0,prev.history.length)};
    if (!isDeepStrictEqual(prev,unchanged) || o.history.length !== prev.history.length + 1) {
      throw new Error('订单成交明细或原有进度不可更改');
    }
    const result = db.prepare('UPDATE orders SET status=?,updated_at=? WHERE id=? AND status=?')
      .run(o.status,o.updatedAt,o.id,prev.status);
    if (result.changes !== 1) throw new Error('订单进度已变化，请重新加载');
    event.run(o.id,prev.history.length,o.status,o.history.at(-1).at);
  }
}

function write(db, prev, data, revision) {
  const state = data.tableState;
  db.prepare(`INSERT INTO store_meta(id,revision,menu_version,table_version,next_table,has_pin)
    VALUES (1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,
    menu_version=excluded.menu_version, table_version=excluded.table_version,
    next_table=excluded.next_table, has_pin=excluded.has_pin`)
    .run(revision,data.version,state?.version ?? null,state?.nextNumber ?? null,Number(!!data.adminAuth));
  if (prev?.adminAuth !== data.adminAuth) {
    if (!data.adminAuth) throw new Error('禁止清空管理码');
    db.prepare(`INSERT INTO admin_auth(id,salt,pin_hash) VALUES (1,?,?)
      ON CONFLICT(id) DO UPDATE SET salt=excluded.salt, pin_hash=excluded.pin_hash`)
      .run(data.adminAuth.salt,data.adminAuth.hash);
  }
  if (prev?.menu !== data.menu) {
    // 菜单和桌码是独立的小集合，版本与集合内容必须一起切换。
    db.exec('DELETE FROM menu_items');
    const add = db.prepare(`INSERT INTO menu_items(id,position,name,category,price_fen,description,tags_json,
      image,active,sold_out) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    data.menu.forEach((item,i) => add.run(item.id,i,item.name,item.category,item.price,
      item.description,JSON.stringify(item.tags),item.image,Number(item.active),Number(item.soldOut)));
  }
  if (prev?.tableState !== state) {
    db.exec('DELETE FROM dining_tables');
    const add = db.prepare('INSERT INTO dining_tables(number,label,active) VALUES (?,?,?)');
    for (const t of state?.tables || []) add.run(t.number,t.label,Number(t.active));
  }
  writeOrders(db,prev?.orders || [],data.orders);
}

// 在短事务内持有文件句柄，完成后关闭。所有对外事件均由服务层在提交成功后触发。
function transaction(file, check, run) {
  check();
  const db = new DatabaseSync(file, {enableForeignKeyConstraints:true, allowExtension:false});
  try {
    check();
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    const result = run(db);
    check();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

function openSqlite(file, check, validateSnapshot, seed) {
  const { data, revision } = transaction(file, check, db => {
    if (seed) {
      db.exec(SCHEMA);
      write(db,null,seed,1);
    }
    if (db.prepare('PRAGMA user_version').get().user_version !== 1 ||
        db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('门店数据库版本或内容异常，请核对备份');
    }
    const loaded = load(db);
    validateSnapshot(loaded.data);
    return loaded;
  });
  let version = revision;
  function commit(previous, next) {
    transaction(file, check, db => {
      const row = db.prepare('SELECT revision FROM store_meta WHERE id=1').get();
      if (row?.revision !== version) throw new Error('门店数据库已被其他服务修改，请重新加载');
      write(db,previous,next,version + 1);
    });
    version++;
  }
  return {data, commit};
}

module.exports = { openSqlite };
