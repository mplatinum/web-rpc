/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { RpcWebsocketClient, JsonRpc } from '../client/index.js';
import { RpcError, RpcErrors } from '../errors.js';

type Listener = (...args: any[]) => void;

class MockSocket {
  public sent: unknown[] = [];
  public throwOnSend = false;
  readyState = 0;
  binaryType?: string;
  private readonly listeners: Record<
    'open' | 'close' | 'error' | 'message',
    Listener[]
  > = {
    open: [],
    close: [],
    error: [],
    message: [],
  };

  addEventListener(
    event: 'open' | 'close' | 'error' | 'message',
    listener: Listener
  ): void {
    this.listeners[event].push(listener);
  }

  removeEventListener(
    event: 'open' | 'close' | 'error' | 'message',
    listener: Listener
  ): void {
    this.listeners[event] = this.listeners[event].filter((l) => l !== listener);
  }

  send(data: unknown): void {
    if (this.throwOnSend) throw new Error('send failed');
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close');
  }

  emit(event: 'open' | 'close' | 'error' | 'message', payload?: any): void {
    this.listeners[event].forEach((fn) => fn(payload));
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
  const socket = new MockSocket();
  const codec = new JsonRpc();
  const client = new RpcWebsocketClient(socket as any, { codec });

  const connected = client.connect();
  socket.emitOpen();
  await connected;

  const pending = client.call('sum', { a: 1, b: 2 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(socket.sent.length, 1);
  const outbound = JSON.parse(String(socket.sent[0]));
  socket.emitMessage(
    JSON.stringify({ jsonrpc: '2.0', id: outbound.id, result: 3 })
  );

  const result = await pending;
  assert.equal(result, 3);
});

test('call validates responses when schema is provided', async () => {
  const socket = new MockSocket();
  const codec = new JsonRpc();
  const client = new RpcWebsocketClient(socket as any, {
    codec,
    defaultTimeoutMs: 50,
  });

  const connected = client.connect();
  socket.emitOpen();
  await connected;

  const schema = z.object({ total: z.number() });
  const pending = client.call('sum', { a: 1, b: 2 }, { schema });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const outbound = JSON.parse(String(socket.sent[0]));

  socket.emitMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: outbound.id,
      result: { total: 'nope' },
    })
  );

  await assert.rejects(
    () => pending,
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('call rejects when send fails', async () => {
  const socket = new MockSocket();
  socket.throwOnSend = true;
  const client = new RpcWebsocketClient(socket as any, {
    codec: new JsonRpc(),
  });

  const connected = client.connect();
  socket.emitOpen();
  await connected;
  await assert.rejects(() => client.call('boom', {}), /send failed/);
});

test('call times out if no response', async () => {
  const socket = new MockSocket();
  const client = new RpcWebsocketClient(socket as any, {
    codec: new JsonRpc(),
    defaultTimeoutMs: 5,
  });

  const connected = client.connect();
  socket.emitOpen();
  await connected;
  await assert.rejects(() => client.call('slow', {}), /Timeout after 5ms/);
});

test('notify sends payload', async () => {
  const socket = new MockSocket();
  const client = new RpcWebsocketClient(socket as any, {
    codec: new JsonRpc(),
  });

  const connected = client.connect();
  socket.emitOpen();
  await connected;
  await client.notify('ping', { value: 1 });
  assert.equal(socket.sent.length, 1);
  const payload = JSON.parse(String(socket.sent[0]));
  assert.equal(payload.method, 'ping');
  assert.equal(payload.id, undefined);
});

test('invokes onNotification for incoming notification', async () => {
  const socket = new MockSocket();
  const codec = new JsonRpc();
  const client = new RpcWebsocketClient(socket as any, { codec });

  const connected = client.connect();
  socket.emitOpen();
  await connected;

  let received;
  client.onNotification((payload) => {
    received = payload;
  });

  socket.emitMessage(
    JSON.stringify({ jsonrpc: '2.0', method: 'notify', params: { ok: true } })
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(received);
  assert.equal((received as any).method, 'notify');
});

test('rejects pending call when socket closes', async () => {
  const socket = new MockSocket();
  const codec = new JsonRpc();
  const client = new RpcWebsocketClient(socket as any, {
    codec,
    defaultTimeoutMs: 50,
  });

  const connected = client.connect();
  socket.emitOpen();
  await connected;

  const pending = client.call('will-close', {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  socket.close();

  await assert.rejects(() => pending, /Socket closed/);
});

test('forwards unsolicited errors to onError', async () => {
  const socket = new MockSocket();
  const codec = new JsonRpc();
  const client = new RpcWebsocketClient(socket as any, { codec });

  const connected = client.connect();
  socket.emitOpen();
  await connected;

  const seen: unknown[] = [];
  client.onError = (err) => seen.push(err);

  socket.emitMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    })
  );

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(seen.length, 1);
  const err = seen[0] as any;
  assert.ok(err instanceof RpcError);
  assert.equal(err.error, RpcErrors.PARSE_ERROR);
});

test('forwards bare code/message errors to onError', async () => {
  const socket = new MockSocket();
  const codec = new JsonRpc();
  const client = new RpcWebsocketClient(socket as any, { codec });

  const connected = client.connect();
  socket.emitOpen();
  await connected;

  let received: RpcError | undefined;
  client.onError = (err) => {
    if (err instanceof RpcError) {
      received = err;
    }
  };

  socket.emitMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      code: -32700,
      message: 'Parse error',
    })
  );

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(received);
  assert.equal(received?.error, RpcErrors.PARSE_ERROR);
});

test('binds to sockets that only support .on', async () => {
  class OnOnlySocket {
    public listeners: Record<string, Listener[]> = {
      open: [],
      close: [],
      error: [],
      message: [],
    };
    public sent: unknown[] = [];
    readyState = 0;

    on(
      event: 'open' | 'close' | 'error' | 'message',
      listener: Listener
    ): void {
      this.listeners[event].push(listener);
    }

    send(data: unknown): void {
      this.sent.push(data);
    }

    close(): void {
      this.readyState = 3;
      this.listeners.close.forEach((fn) => fn());
    }

    emit(event: 'open' | 'message', payload?: any): void {
      this.listeners[event].forEach((fn) => fn(payload));
    }
  }

  const socket = new OnOnlySocket();
  const client = new RpcWebsocketClient(socket as any, {
    codec: new JsonRpc(),
  });

  socket.readyState = 1;
  socket.emit('open');

  const pending = client.call('echo', {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  const outbound = JSON.parse(String(socket.sent[0]));

  socket.emit(
    'message',
    JSON.stringify({ jsonrpc: '2.0', id: outbound.id, result: 'ok' })
  );
  const result = await pending;
  assert.equal(result, 'ok');
});
