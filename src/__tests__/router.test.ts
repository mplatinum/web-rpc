import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { JsonRpc } from '../codec.js';
import { RpcError, RpcErrors } from '../errors.js';
import { RpcRouter, createRouter } from '../router.js';
import { WsHandler, WsTransport } from '../ws.js';

const tick = async (ms = 0) =>
  new Promise((resolve) => setTimeout(resolve, ms));
type SocketMessageHandler = (data: unknown) => void;
type SocketCloseHandler = (code?: number, reason?: string) => void;

class MockSocket {
  public sent: unknown[] = [];
  readonly readyState = 1;
  private messageHandlers: SocketMessageHandler[] = [];
  private closeHandlers: SocketCloseHandler[] = [];
  private errorHandlers: Array<(err: unknown) => void> = [];

  on(event: 'message', listener: SocketMessageHandler): void;
  on(event: 'close', listener: SocketCloseHandler): void;
  on(event: 'error', listener: (err: unknown) => void): void;
  on(
    event: 'message' | 'close' | 'error',
    listener:
      | SocketMessageHandler
      | SocketCloseHandler
      | ((err: unknown) => void)
  ): void {
    if (event === 'message')
      this.messageHandlers.push(listener as SocketMessageHandler);
    if (event === 'close')
      this.closeHandlers.push(listener as SocketCloseHandler);
    if (event === 'error')
      this.errorHandlers.push(listener as (err: unknown) => void);
  }

  addEventListener(
    event: 'message' | 'close' | 'error',
    listener:
      | SocketMessageHandler
      | SocketCloseHandler
      | ((err: unknown) => void)
  ): void {
    if (event === 'message') {
      this.on(event, listener as SocketMessageHandler);
      return;
    }
    if (event === 'close') {
      this.on(event, listener as SocketCloseHandler);
      return;
    }
    this.on(event, listener as (err: unknown) => void);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(_code?: number, _reason?: string): void {
    this.closeHandlers.forEach((handler) => handler(_code, _reason));
  }

  emitMessage(data: unknown): void {
    this.messageHandlers.forEach((handler) => handler(data));
  }

  emitError(err: unknown): void {
    this.errorHandlers.forEach((handler) => handler(err));
  }
}

test('throws when method is not registered', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });

  await assert.rejects(
    () => router.call('missing', {}, null),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.METHOD_NOT_FOUND
  );
});

test('invokes registered handler with state', async () => {
  const router = new RpcRouter<{ count: number }>({ codec: new JsonRpc() });
  router.on('increment', z.void(), (state) => {
    state.count += 1;
    return state.count;
  });

  const state = { count: 0 };
  const result = await router.call('increment', state, undefined);

  assert.equal(result, 1);
  assert.equal(state.count, 1);
});

test('validates params with provided schema', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const Message = z.object({ value: z.number() });
  router.on('double', Message, (_state, params) => params.value * 2);

  const ok = await router.call('double', {}, { value: 3 });
  assert.equal(ok, 6);

  await assert.rejects(
    () => router.call('double', {}, { value: 'nope' }),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('infers schemas from router options when registering routes', async () => {
  const schemas = {
    sum: z.object({ a: z.number(), b: z.number() }),
  } as const;
  const router = new RpcRouter({
    codec: new JsonRpc(),
    schemas,
  });

  router.on('sum', (_state, params) => params.a + params.b);

  const ok = await router.call('sum', {}, { a: 2, b: 3 });
  assert.equal(ok, 5);

  await assert.rejects(
    () => router.call('sum', {}, { a: 2, b: 'x' }),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );

  assert.throws(
    () =>
      // @ts-expect-error testing runtime guard for missing schema
      router.on('missing', () => 'no schema'),
    /No schema found/
  );
});

test('enforces protected predicate', async () => {
  const router = new RpcRouter<{ user?: string }>({ codec: new JsonRpc() });
  router
    .protected((state) => Boolean(state.user))
    .on('secure', z.void(), () => 'ok');

  await assert.rejects(
    () => router.call('secure', {}, undefined),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.UNAUTHORIZED
  );

  const result = await router.call('secure', { user: 'alice' }, undefined);
  assert.equal(result, 'ok');
});

test('infers schemas inside protected scopes', async () => {
  const schemas = {
    whoami: z.void(),
  } as const;
  const router = createRouter<{ user?: string }, typeof schemas>({
    codec: new JsonRpc(),
    schemas,
  });

  router
    .protected((state) => Boolean(state.user))
    .on('whoami', (state) => state.user);

  await assert.rejects(
    () => router.call('whoami', {}, undefined),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.UNAUTHORIZED
  );

  const ok = await router.call('whoami', { user: 'bob' }, undefined);
  assert.equal(ok, 'bob');
});

test('bubbles RpcError returned by handler', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  router.on(
    'fails',
    z.void(),
    () => new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'bad' })
  );

  await assert.rejects(
    () => router.call('fails', {}, undefined),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('propagates unknown errors as RpcError', async () => {
  const router = new RpcRouter({
    codec: new JsonRpc(),
  });

  router.on('boom', z.void(), () => {
    throw new Error('kaboom');
  });

  await assert.rejects(
    () => router.call('boom', {}, undefined),
    (err: unknown) =>
      err instanceof RpcError &&
      err.error === RpcErrors.INTERNAL_ERROR &&
      err.message === 'kaboom'
  );
});

test('allows defining per-route error handlers', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const Message = z.object({ value: z.number() });

  router
    .on('danger', Message, () => {
      throw new Error('bad things happened');
    })
    .error((state, params, err) => {
      assert.deepEqual(state, { user: 'alice' });
      assert.equal(params.value, 123);
      assert.ok(err instanceof Error);
      return new RpcError({
        error: RpcErrors.INVALID_PARAMS,
        message: 'customized',
      });
    });

  await assert.rejects(
    () => router.call('danger', { user: 'alice' }, { value: 123 }),
    (err: unknown) =>
      err instanceof RpcError &&
      err.error === RpcErrors.INVALID_PARAMS &&
      err.message === 'customized'
  );
});

test('route error handler receives validation errors', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const Message = z.object({ value: z.number() });
  let seen: unknown;

  router
    .on('sum', Message, () => 'ok')
    .error((_state, _params, err) => {
      seen = err;
      return new RpcError({
        error: RpcErrors.INTERNAL_ERROR,
        message: 'from error handler',
      });
    });

  await assert.rejects(
    () => router.call('sum', {}, { value: 'nope' }),
    (err: unknown) =>
      err instanceof RpcError && err.message === 'from error handler'
  );

  assert.ok(seen instanceof RpcError);
});

test('uses default codec and transport when none provided', () => {
  const router = new RpcRouter();

  assert.ok(router.codec instanceof JsonRpc);
  assert.ok(router.transport instanceof WsTransport);
});

test('newHandler builds transport-backed handler with router codec', async () => {
  const router = new RpcRouter();
  router.on('ping', z.void(), () => 'pong');

  const socket = new MockSocket();
  const handler = router.newHandler('ws', socket, {});

  assert.ok(handler instanceof WsHandler);

  socket.emitMessage(
    await router.codec.encodeRequest({ id: 1, method: 'ping' })
  );
  await tick();

  const payload = JSON.parse(String(socket.sent[0]));
  assert.equal(payload.result, 'pong');
});
