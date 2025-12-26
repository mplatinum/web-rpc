import assert from 'node:assert/strict';
import test from 'node:test';
import { JsonRpc } from '../codec';
import { RpcError, RpcErrors } from '../errors';
import { RpcClient } from '../client';

const sleep = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

type Listener = (...args: any[]) => void;

class MockSocket {
  public sent: unknown[] = [];
  public closed?: { code?: number; reason?: string };
  public throwOnSend = false;
  readyState: number;
  url?: string;
  protocols?: string | string[];
  private readonly listeners: Record<'open' | 'close' | 'error' | 'message', Listener[]> = {
    open: [],
    close: [],
    error: [],
    message: []
  };

  constructor(state: number, url?: string, protocols?: string | string[]) {
    this.readyState = state;
    this.url = url;
    this.protocols = protocols;
  }

  addEventListener(event: 'open' | 'close' | 'error' | 'message', listener: Listener): void {
    this.listeners[event].push(listener);
  }

  on(event: 'open' | 'close' | 'error' | 'message', listener: Listener): void {
    this.listeners[event].push(listener);
  }

  removeEventListener(event: 'open' | 'close' | 'error' | 'message', listener: Listener): void {
    this.listeners[event] = this.listeners[event].filter(l => l !== listener);
  }

  send(data: unknown): void {
    if (this.throwOnSend) throw new Error('send failed');
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit('close', code, reason);
  }

  emit(event: 'open' | 'close' | 'error' | 'message', ...args: any[]): void {
    this.listeners[event].forEach(fn => fn(...args));
  }

  emitOpen(): void {
    this.readyState = 1;
    this.emit('open');
  }

  emitMessage(data: unknown): void {
    this.emit('message', { data });
  }
}

test('call sends request and resolves response', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(1);
  const client = new RpcClient({ socket: socket as any, codec, defaultTimeoutMs: 50 });

  const pending = client.call('sum', { a: 1, b: 2 });
  assert.equal(socket.sent.length, 1);
  const outbound = JSON.parse(String(socket.sent[0]));
  socket.emitMessage(codec.encodeResponse(outbound.id, 3));

  const result = await pending;
  assert.equal(result, 3);
});

test('call rejects when send fails', async () => {
  const socket = new MockSocket(1);
  socket.throwOnSend = true;
  const client = new RpcClient({ socket: socket as any, codec: new JsonRpc() });

  await assert.rejects(() => client.call('boom', {}), /send failed/);
});

test('call times out', async () => {
  const client = new RpcClient({ socket: new MockSocket(1) as any, codec: new JsonRpc(), defaultTimeoutMs: 5 });
  await assert.rejects(() => client.call('slow', {}), /Timed out after 5ms/);
});

test('call aborts via signal', async () => {
  const client = new RpcClient({ socket: new MockSocket(1) as any, codec: new JsonRpc(), defaultTimeoutMs: 50 });
  const controller = new AbortController();
  const pending = client.call('cancel', {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(() => pending, /Call aborted/);
});

test('queues call until socket opens', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(0);
  const client = new RpcClient({ socket: socket as any, codec, defaultTimeoutMs: 50 });

  const pending = client.call('hello', {});
  assert.equal(socket.sent.length, 0);
  socket.emitOpen();
  assert.equal(socket.sent.length, 1);

  const outbound = JSON.parse(String(socket.sent[0]));
  socket.emitMessage(codec.encodeResponse(outbound.id, 'hi'));
  const result = await pending;
  assert.equal(result, 'hi');
});

test('rejects call when queueing disabled', async () => {
  const client = new RpcClient({
    socket: new MockSocket(0) as any,
    codec: new JsonRpc(),
    queuePendingDuringReconnect: false
  });

  await assert.rejects(() => client.call('now', {}), /Socket not connected/);
});

test('notify queues and flushes on open', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(0);
  const client = new RpcClient({ socket: socket as any, codec });

  await client.notify('ping', {});
  assert.equal(socket.sent.length, 0);
  socket.emitOpen();
  assert.equal(socket.sent.length, 1);
  const payload = JSON.parse(String(socket.sent[0]));
  assert.equal(payload.method, 'ping');
  assert.equal(payload.id, undefined);
});

test('notify errors when queueing disabled', async () => {
  const client = new RpcClient({
    socket: new MockSocket(0) as any,
    codec: new JsonRpc(),
    queuePendingDuringReconnect: false
  });

  await assert.rejects(() => client.notify('nope', {}), /Socket not connected/);
});

test('appends auth token to call and notify payloads', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(1);
  const client = new RpcClient({
    socket: socket as any,
    codec,
    getAuthToken: () => 'secret'
  });

  const callPromise = client.call('secure', {});
  await sleep();
  const callPayload = JSON.parse(String(socket.sent[0]));
  assert.equal(callPayload.authToken, 'secret');
  socket.emitMessage(codec.encodeResponse(callPayload.id, true));
  await callPromise;

  await client.notify('also-secure', {});
  assert.equal(socket.sent.length, 2);
  const notifyPayload = JSON.parse(String(socket.sent[1]));
  assert.equal(notifyPayload.authToken, 'secret');
});

test('handles server-initiated request responses and errors', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(1);
  const client = new RpcClient({ socket: socket as any, codec });

  client.on('server-hello', params => ({ echoed: params }));
  socket.emitMessage(codec.encodeRequest({ id: 7, method: 'server-hello', params: { v: 1 } }));
  await sleep();
  assert.equal(socket.sent.length, 1);
  const response = JSON.parse(String(socket.sent[0]));
  assert.equal(response.id, 7);
  assert.deepEqual(response.result, { echoed: { v: 1 } });

  client.on('boom', () => {
    throw new RpcError({ error: RpcErrors.UNAUTHORIZED, message: 'nope' });
  });
  socket.emitMessage(codec.encodeRequest({ id: 8, method: 'boom' }));
  await sleep();
  const errPayload = JSON.parse(String(socket.sent[1]));
  assert.equal(errPayload.error.code, -32001);
});

test('responds with method not found for unknown server calls', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(1);
  new RpcClient({ socket: socket as any, codec });

  socket.emitMessage(codec.encodeRequest({ id: 10, method: 'missing' }));
  const errPayload = JSON.parse(String(socket.sent[0]));
  assert.equal(errPayload.error.code, -32601);
});

test('pending call rejects on error response', async () => {
  const codec = new JsonRpc();
  const socket = new MockSocket(1);
  const client = new RpcClient({ socket: socket as any, codec });

  const pending = client.call('fail', {});
  const outbound = JSON.parse(String(socket.sent[0]));
  socket.emitMessage(codec.encodeError(outbound.id, new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'bad' })));

  await assert.rejects(
    () => pending,
    (err: unknown) => err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('rejects pending calls when socket closes', async () => {
  const socket = new MockSocket(1);
  const client = new RpcClient({ socket: socket as any, codec: new JsonRpc() });

  const pending = client.call('open', {});
  socket.close();

  await assert.rejects(
    () => pending,
    (err: unknown) => err instanceof RpcError && err.message === 'Connection closed'
  );
});

test('emits error when decode fails', async () => {
  const socket = new MockSocket(1);
  const codec = new JsonRpc();
  let captured: unknown;
  const client = new RpcClient({ socket: socket as any, codec });
  client.onError(err => {
    captured = err;
  });

  socket.emitMessage(Buffer.from('not json'));
  await sleep();
  assert.ok(captured instanceof RpcError || captured instanceof Error);
});
