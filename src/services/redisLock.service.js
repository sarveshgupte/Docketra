const crypto = require('crypto');
const { getRedisClient, isRedisReady } = require('../config/redis');

const inMemoryLocks = new Map();

const getLockRedisClient = () => {
  const redis = getRedisClient();
  if (!redis) return null;
  if (process.env.NODE_ENV === 'production') return redis;
  return isRedisReady() ? redis : null;
};

const acquireLock = async ({ key, ttlSeconds = 30 }) => {
  const token = crypto.randomUUID();
  const redis = getLockRedisClient();

  if (!redis) {
    const current = inMemoryLocks.get(key);
    if (current && current.expiresAt > Date.now()) {
      return { acquired: false };
    }
    inMemoryLocks.set(key, { token, expiresAt: Date.now() + ttlSeconds * 1000 });
    return { acquired: true, key, token };
  }

  const response = await redis.set(key, token, 'NX', 'EX', ttlSeconds);
  if (response !== 'OK') {
    return { acquired: false };
  }
  return { acquired: true, key, token };
};

const releaseLock = async ({ key, token }) => {
  if (!key || !token) {
    return;
  }

  const redis = getLockRedisClient();
  if (!redis) {
    const current = inMemoryLocks.get(key);
    if (current?.token === token) {
      inMemoryLocks.delete(key);
    }
    return;
  }

  await redis.eval(
    `
      if redis.call("GET", KEYS[1]) == ARGV[1] then
        return redis.call("DEL", KEYS[1])
      end
      return 0
    `,
    1,
    key,
    token
  );
};

const withLock = async ({ key, ttlSeconds = 30 }, fn) => {
  const lock = await acquireLock({ key, ttlSeconds });
  if (!lock?.acquired) {
    return { skipped: true, reason: 'lock_held' };
  }
  try {
    const value = await fn();
    return { skipped: false, value };
  } finally {
    await releaseLock(lock).catch(() => {});
  }
};

module.exports = {
  acquireLock,
  releaseLock,
  withLock,
};
