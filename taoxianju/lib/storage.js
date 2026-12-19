'use strict';

// 仅供服务端使用。目录与文件名由服务端决定，外部只传入已校验的快照或图片数据。
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { openSqlite } = require('./sqlite');

const IMAGE_URL = /^\/images\/uploads-([0-9a-f]{64})\.jpg$/;
const IMAGE_LIMIT = 2 * 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const lookup = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const real = fs.realpathSync.native;

function contains(root, file) {
  const relative = path.relative(root.toLowerCase(), file.toLowerCase());
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function separate(a, b) {
  if (contains(a, b) || contains(b, a)) throw new Error('请为 DATA_DIR 和 public 设置独立目录');
}

function privateRoot(directory, publicDir) {
  const target = path.resolve(directory);
  const web = real(publicDir);
  separate(target, path.resolve(publicDir));
  // 创建前解析已有父目录，避免经目录联接或软链接在网页目录中建子目录。
  let existing = target;
  while (!lookup(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error('数据目录不可用');
    existing = parent;
  }
  separate(path.resolve(real(existing), path.relative(existing, target)), web);
  if (!lookup(target)) fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  if (!lookup(target).isDirectory()) throw new Error('数据目录必须是普通目录');
  const root = real(target);
  separate(root, web);
  return root;
}

function sameFile(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino;
}

function regular(info) {
  if (!info?.isFile() || info.nlink !== 1n) throw new Error('数据文件必须是无链接的普通文件');
}

// 先检查目录项，再核对实际打开的文件。读数据和发送照片都不二次按路径打开。
function readPrivate(file, limit = Infinity) {
  const info = lookup(file);
  if (!info) return null;
  regular(info);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) |
    (fs.constants.O_NONBLOCK || 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    regular(opened);
    if (!sameFile(info, opened) || opened.size > limit) throw new Error('数据文件无法校验');
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function atomicWrite(file, bytes, beforeCommit) {
  const tmp = file + '.' + randomBytes(20).toString('hex') + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  let created;
  try {
    try {
      created = fs.fstatSync(fd, { bigint: true });
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    beforeCommit();
    const written = lookup(tmp);
    regular(written);
    if (!sameFile(created, written)) throw new Error('临时文件已变动，拒绝提交');
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      if (sameFile(created, lookup(tmp))) fs.unlinkSync(tmp);
    } catch { /* 保留原始的写入错误。 */ }
    throw error;
  }
}

function freezeSnapshot(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const part of Object.values(value)) freezeSnapshot(part);
    Object.freeze(value);
  }
  return value;
}

function openStore(directory, { publicDir, initialData, tableState, decodeImageData, fail, validateSnapshot }) {
  const dir = privateRoot(directory, publicDir);
  const root = lookup(dir);
  const file = path.join(dir, 'store.sqlite');
  const marker = file + '.ready';
  const legacy = path.join(dir, 'store.json');
  const uploads = path.join(dir, 'uploads');

  function checkRoot() {
    const now = lookup(dir);
    if (!sameFile(root, now) || !now.isDirectory() || path.relative(dir, real(dir))) {
      throw new Error('数据目录已变动，拒绝访问');
    }
  }
  function imageDirectory(create) {
    checkRoot();
    if (!lookup(uploads)) {
      if (!create) return false;
      fs.mkdirSync(uploads, { mode: 0o700 });
    }
    if (!lookup(uploads).isDirectory() || path.relative(uploads, real(uploads))) {
      throw new Error('图片目录不可用');
    }
    return true;
  }

  function save(next) {
    validateSnapshot(next);
    freezeSnapshot(next);
    sqlite.commit(current, next);
    current = next;
  }

  function imageBytes(url) {
    const match = typeof url === 'string' && IMAGE_URL.exec(url);
    if (!match) return null;
    try {
      if (!imageDirectory(false)) return null;
      const bytes = readPrivate(path.join(uploads, path.basename(url)), IMAGE_LIMIT);
      if (bytes && digest(bytes) === match[1]) return bytes;
    } catch { /* 对缺失、改动和不可访问的照片统一返回不存在。 */ }
    return null;
  }
  function saveImage(data) {
    const bytes = decodeImageData(data);
    const url = '/images/uploads-' + digest(bytes) + '.jpg';
    if (imageBytes(url)) return url;
    imageDirectory(true);
    const destination = path.join(uploads, path.basename(url));
    atomicWrite(destination, bytes, () => {
      if (!imageDirectory(false) || lookup(destination)) throw new Error('图片保存位置异常');
    });
    return url;
  }
  function serveImage(req, res, url) {
    const bytes = imageBytes(url);
    if (!bytes) return fail(404, 'NOT_FOUND', '该图片不存在');
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': bytes.length,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  function checkDatabase() {
    checkRoot();
    const now = lookup(file);
    if (!sameFile(original, now)) throw new Error('门店数据库已被其他服务修改，请重新加载');
    regular(now);
    for (const ext of ['-journal','-wal','-shm']) {
      const info = lookup(file + ext);
      if (info) regular(info);
    }
  }

  imageDirectory(false);
  checkRoot();
  let original = lookup(file), seed;
  const ready = lookup(marker);
  if (ready) regular(ready);
  if (!original) {
    // 已完成首次初始化的目录若丢库，拒绝回退到旧 JSON 或自动新建空店。
    if (ready || ['-journal','-wal','-shm'].some(ext => lookup(file + ext))) {
      throw new Error('门店数据库缺失，请从完整备份恢复');
    }
    const json = readPrivate(legacy);
    if (json === null) seed = initialData();
    else {
      try { seed = JSON.parse(json.toString('utf8')); }
      catch { throw new Error('store.json 格式异常，未覆盖原文件'); }
    }
    validateSnapshot(seed);
    if (json && !Object.hasOwn(seed,'tableState') && tableState) {
      seed.tableState = tableState(seed);
      validateSnapshot(seed);
    }
    checkRoot();
    const fd = fs.openSync(file, 'wx', 0o600);
    try { original = fs.fstatSync(fd, {bigint:true}); }
    finally { fs.closeSync(fd); }
  }
  let sqlite;
  try { sqlite = openSqlite(file,checkDatabase,validateSnapshot,seed); }
  catch (error) {
    // 只回收本进程刚创建且初始化事务未成功的空文件。旧 JSON 与任何既有数据库都不覆盖。
    if (seed && sameFile(original,lookup(file)) && lookup(file).size === 0n) fs.unlinkSync(file);
    throw error;
  }
  if (!ready) atomicWrite(marker,Buffer.from('store.sqlite\n'),checkDatabase);
  let current = freezeSnapshot(sqlite.data);
  return { get data() { return current; }, save, saveImage, hasImage: url => !!imageBytes(url), serveImage };
}

module.exports = { openStore };
