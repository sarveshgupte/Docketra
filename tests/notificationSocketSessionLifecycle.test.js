#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const notificationSocketService = require('../src/services/notificationSocket.service');

function createSocket(id, identity) {
  return {
    id,
    data: { notificationIdentity: identity },
    disconnectCalls: 0,
    disconnect(force) {
      if (force) this.disconnectCalls += 1;
    },
  };
}

function run() {
  const { setIoInstanceForTests, resetSocketSchedulerForTests, startSocketRevalidationScheduler, stopSocketRevalidationSchedulerIfIdle, socketMetaById } = notificationSocketService.__private;

  const socketA = createSocket('a', { firmId: 'firm-1', userMongoId: 'u-1', userId: 'DK-A' });
  const socketB = createSocket('b', { firmId: 'firm-1', userMongoId: 'u-2', userId: 'DK-B' });
  const socketC = createSocket('c', { firmId: 'firm-2', userMongoId: 'u-1', userId: 'DK-A' });

  setIoInstanceForTests({
    sockets: {
      sockets: new Map([
        ['a', socketA],
        ['b', socketB],
        ['c', socketC],
      ]),
    },
  });

  notificationSocketService.disconnectUserSockets({ firmId: 'firm-1', userMongoId: 'u-1' });
  assert.strictEqual(socketA.disconnectCalls, 1, 'matching firm+user socket should disconnect');
  assert.strictEqual(socketB.disconnectCalls, 0, 'same firm different user should remain connected');
  assert.strictEqual(socketC.disconnectCalls, 0, 'different firm should remain connected');

  // Scheduler can start and stop cleanly (no leaked timer when no sockets tracked)
  socketMetaById.clear();
  startSocketRevalidationScheduler();
  stopSocketRevalidationSchedulerIfIdle();
  resetSocketSchedulerForTests();
  setIoInstanceForTests(null);

  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'notificationSocket.service.js'), 'utf8');
  assert(!source.includes("ioInstance.on('connection', () => {})"), 'no duplicate no-op connection handler should be registered');

  console.log('notificationSocketSessionLifecycle behavior tests passed');
}

async function testCrossInstanceRedisBusFanout() {
  const { EventEmitter } = require('events');
  const redisConfigPath = require.resolve('../src/config/redis');
  const servicePath = require.resolve('../src/services/notificationSocket.service');
  const origRedisCache = require.cache[redisConfigPath];
  const origServiceCache = require.cache[servicePath];

  const published = [];
  const subscribedChannels = [];
  let subscriberInstance = null;
  const fakeRedis = new EventEmitter();
  fakeRedis.status = 'connecting';
  fakeRedis.publish = async (channel, payload) => {
    published.push({ channel, payload: JSON.parse(payload) });
    return 1;
  };
  fakeRedis.duplicate = () => {
    const sub = new EventEmitter();
    sub.status = 'ready';
    sub.subscribe = async (channel) => {
      subscribedChannels.push(channel);
    };
    sub.disconnect = () => {};
    subscriberInstance = sub;
    return sub;
  };

  try {
    require.cache[redisConfigPath] = {
      id: redisConfigPath,
      filename: redisConfigPath,
      loaded: true,
      exports: {
        getRedisClient: () => fakeRedis,
        isRedisReady: () => fakeRedis.status === 'ready',
      },
    };
    delete require.cache[servicePath];

    const svc = require('../src/services/notificationSocket.service');
    const emittedRooms = [];
    const socketA = createSocket('a', { firmId: 'firm-1', userMongoId: 'u-1', userId: 'X000001' });
    svc.__private.setIoInstanceForTests({
      to: (room) => ({
        emit: (eventName, payload) => emittedRooms.push({ room, eventName, payload }),
      }),
      sockets: { sockets: new Map([['a', socketA]]) },
    });

    // Delayed Redis ready triggers subscription cleanly
    const earlySub = await svc.__private.ensureSocketBusSubscription();
    assert.strictEqual(earlySub, null);
    assert.strictEqual(subscribedChannels.length, 0);

    fakeRedis.status = 'ready';
    fakeRedis.emit('ready');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepStrictEqual(subscribedChannels, [svc.__private.SOCKET_BUS_CHANNEL]);

    // Local emit + disconnect also publish to Redis bus for sibling servers
    svc.emitUserNotification({
      firmId: 'firm-1',
      userId: 'X000001',
      notification: { _id: 'n1', type: 'DOCKET', title: 'Assigned', message: 'Check docket', createdAt: '2026-01-01T00:00:00Z' },
    });
    svc.disconnectUserSockets({ firmId: 'firm-1', userMongoId: 'u-1' });
    assert.strictEqual(emittedRooms.length, 1);
    assert.strictEqual(socketA.disconnectCalls, 1);
    assert.strictEqual(published.length, 2);
    assert.strictEqual(published[0].payload.type, 'notification:new');
    assert.strictEqual(published[1].payload.type, 'disconnect:user');

    // Message from another instance delivers locally to socket room and disconnects target socket
    const remoteSocket = createSocket('remote-1', { firmId: 'firm-1', userMongoId: 'u-2', userId: 'X000002' });
    svc.__private.setIoInstanceForTests({
      to: (room) => ({
        emit: (eventName, payload) => emittedRooms.push({ room, eventName, payload }),
      }),
      sockets: { sockets: new Map([['remote-1', remoteSocket]]) },
    });

    subscriberInstance.emit(
      'message',
      svc.__private.SOCKET_BUS_CHANNEL,
      JSON.stringify({
        origin: 'other-server-instance',
        type: 'notification:new',
        data: { firmId: 'firm-1', userId: 'X000002', payload: { id: 'n2', title: 'Remote' } },
      })
    );
    subscriberInstance.emit(
      'message',
      svc.__private.SOCKET_BUS_CHANNEL,
      JSON.stringify({
        origin: 'other-server-instance',
        type: 'disconnect:user',
        data: { firmId: 'firm-1', userXid: 'X000002' },
      })
    );

    assert.strictEqual(emittedRooms.length, 2);
    assert.strictEqual(emittedRooms[1].room, 'notifications:firm-1:X000002');
    assert.strictEqual(emittedRooms[1].payload.id, 'n2');
    assert.strictEqual(remoteSocket.disconnectCalls, 1);

    svc.__private.resetSocketSchedulerForTests();
    svc.__private.setIoInstanceForTests(null);
  } finally {
    if (origRedisCache) require.cache[redisConfigPath] = origRedisCache;
    else delete require.cache[redisConfigPath];
    if (origServiceCache) require.cache[servicePath] = origServiceCache;
    else delete require.cache[servicePath];
  }
}

async function main() {
  run();
  await testCrossInstanceRedisBusFanout();
  console.log('notificationSocketSessionLifecycle cross-instance tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
