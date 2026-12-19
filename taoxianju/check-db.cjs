'use strict';

// 本机只读核对。只显示表结构版本与统计，不显示顾客备注、访问凭证或员工资料。
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const file = path.join(dir, 'store.sqlite');
let db;
try {
  const stat = fs.lstatSync(file, { throwIfNoEntry:false });
  if (!stat?.isFile() || stat.nlink !== 1 || !fs.lstatSync(dir).isDirectory()) {
    throw Error('请确认已启动过门店服务，且数据目录与数据库均非链接。');
  }
  db = new DatabaseSync(file, {readOnly:true, allowExtension:false});
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; BEGIN');
  const query = sql => db.prepare(sql).get();
  if (query('PRAGMA user_version').user_version !== 1) throw Error('数据库版本不受支持。');
  if (query('PRAGMA integrity_check').integrity_check !== 'ok' || query('PRAGMA foreign_key_check')) {
    throw Error('数据完整性或外键检查失败，请核对备份。');
  }
  const invalid = query(`SELECT 1 FROM orders o WHERE
    o.total_fen IS NOT (SELECT sum(i.price_fen * i.qty) FROM order_items i WHERE i.order_id=o.id)
    OR o.status IS NOT (SELECT e.status FROM order_events e WHERE e.order_id=o.id ORDER BY e.step DESC LIMIT 1)
    LIMIT 1`);
  if (invalid) throw Error('订单金额或状态历史不一致，请核对备份。');
  const counts=query(`SELECT sqlite_version() engine,
    (SELECT count(*) FROM menu_items) menu, (SELECT count(*) FROM dining_tables) tables_count,
    (SELECT count(*) FROM orders) orders_count, (SELECT count(*) FROM order_items) items_count,
    (SELECT count(*) FROM order_events) events_count, has_pin=(SELECT count(*) FROM admin_auth) config_ok
    FROM store_meta WHERE id=1`);
  if (!counts?.config_ok) throw Error('门店元数据缺失或不一致。');
  console.log('SQLite ' + counts.engine + ' · 结构版本 1 · 只读检查通过');
  console.log('菜品 %d · 桌码 %d · 订单 %d · 明细 %d · 进度 %d', counts.menu, counts.tables_count, counts.orders_count, counts.items_count, counts.events_count);
  console.log('完整性、外键、订单总额及最新进度均一致。');
} catch (err) {
  console.error('未通过检查。' + (err.code ? '请检查本机数据目录和服务状态。' + err.code : err.message));
  process.exitCode = 1;
} finally {
  db?.close();
}
