'use strict';

const { randomBytes, scrypt, scryptSync, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(scrypt);
// 参数固定在服务端。调整时需兼容已有记录或提供迁移步骤。
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const valid = pin => typeof pin === 'string' && /^[0-9]{4,12}$/.test(pin);

function validatePinRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      !Object.hasOwn(record, 'salt') || !Object.hasOwn(record, 'hash') ||
      Object.keys(record).length !== 2 ||
      typeof record.salt !== 'string' || !/^[0-9a-f]{32}$/.test(record.salt) ||
      typeof record.hash !== 'string' || !/^[0-9a-f]{128}$/.test(record.hash)) {
    throw new Error('店主管理码记录损坏，请检查数据备份');
  }
}

// 只在初始化与本机改码时使用同步计算。
function createPinRecord(pin) {
  if (!valid(pin)) throw new Error('店主管理码需为 4 至 12 位数字');
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, 64, options);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

async function verifyPin(pin, record) {
  validatePinRecord(record);
  if (!valid(pin)) return false;
  const hash = await derive(pin, Buffer.from(record.salt, 'hex'), 64, options);
  return timingSafeEqual(hash, Buffer.from(record.hash, 'hex'));
}

module.exports = { validatePinRecord, createPinRecord, verifyPin };
