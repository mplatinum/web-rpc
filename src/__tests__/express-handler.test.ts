/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { ExpressHandler } from '../express.js';
import { JsonRpc, MsgpackRpc, RpcPayload } from '../codec.js';
import { RpcError, RpcErrors, JsonRpcErrorCodes } from '../errors.js';
import { RpcRouter } from '../router.js';

type MockResponseState = {
  statusCode?: number;
  contentType?: string;
  body?: unknown;
  ended?: boolean;
};

const createMockResponse = () => {
  const state: MockResponseState = {};
  const res: Partial<Response> = {
    status(code: number) {
      state.statusCode = code;
      return this as Response;
    },
    type(contentType: string) {
      state.contentType = contentType;
      return this as Response;
    },
    send(body: unknown) {
      state.body = body;
      state.ended = true;
      return this as Response;
    },
    end() {
      state.ended = true;
      return this as Response;
    },
  };

  return { res: res as Response, state };
};

const decodeBody = (state: MockResponseState): RpcPayload => {
  assert.ok(typeof state.body === 'string', 'response body should be a string');
  return JSON.parse(state.body) as RpcPayload;
};

const NoParams = z.union([
  z.undefined(),
  z.tuple([]),
  z.object({}).passthrough(),
]);

test('rejects non-POST requests', async () => {
  const handler = new ExpressHandler({
    router: new RpcRouter({ codec: new JsonRpc() }),
    createState: () => ({}),
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'GET', body: {} } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 405);
  assert.ok('error' in payload);
  assert.equal(
    payload.error.code,
    JsonRpcErrorCodes[RpcErrors.METHOD_NOT_FOUND]
  );
});

test('returns parse error when body is missing', async () => {
  const handler = new ExpressHandler({
    router: new RpcRouter({ codec: new JsonRpc() }),
    createState: () => ({}),
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST' } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 400);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.PARSE_ERROR]);
});

test('rejects invalid request shape', async () => {
  const handler = new ExpressHandler({
    router: new RpcRouter({ codec: new JsonRpc() }),
    createState: () => ({}),
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { id: {}, method: 123 } } as Request,
    res
  );

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 400);
  assert.ok('error' in payload);
  assert.equal(
    payload.error.code,
    JsonRpcErrorCodes[RpcErrors.INVALID_REQUEST]
  );
});

test('handles successful RPC call', async () => {
  const router = new RpcRouter<{ called: boolean }>({ codec: new JsonRpc() });
  router.on('ping', NoParams, (state) => {
    state.called = true;
    return 'pong';
  });

  const handler = new ExpressHandler({
    router,
    createState: () => ({ called: false }),
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { id: 1, method: 'ping' } } as Request,
    res
  );

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 200);
  assert.ok('result' in payload);
  assert.equal(payload.result, 'pong');
});

test('returns RpcError from router', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  router.on(
    'danger',
    NoParams,
    () => new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'nope' })
  );

  const handler = new ExpressHandler({
    router,
    createState: () => ({}),
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { id: 'abc', method: 'danger' } } as Request,
    res
  );

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 422);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.INVALID_PARAMS]);
});

test('supports notifications when allowed', async () => {
  const router = new RpcRouter<{ notified: boolean }>({ codec: new JsonRpc() });
  router.on('notify-me', NoParams, (state) => {
    state.notified = true;
  });

  const handler = new ExpressHandler({
    router,
    createState: () => ({ notified: false }),
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { method: 'notify-me' } } as Request,
    res
  );

  assert.equal(state.statusCode, 204);
  assert.equal(state.body, undefined);
  assert.equal(state.ended, true);
});

test('rejects notifications when disabled', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const handler = new ExpressHandler({
    router,
    createState: () => ({}),
    allowNotifications: false,
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { method: 'notify-me' } } as Request,
    res
  );

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 400);
  assert.ok('error' in payload);
  assert.equal(
    payload.error.code,
    JsonRpcErrorCodes[RpcErrors.INVALID_REQUEST]
  );
});

test('wraps errors from createState', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const handler = new ExpressHandler({
    router,
    createState: () => {
      throw new Error('boom');
    },
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { id: 7, method: 'ping' } } as Request,
    res
  );

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 500);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.INTERNAL_ERROR]);
  assert.equal(payload.error.message, 'Failed to create state');
});

test('maps RpcError thrown from createState', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const handler = new ExpressHandler({
    router,
    createState: () => {
      throw new RpcError({ error: RpcErrors.UNAUTHORIZED, message: 'nope' });
    },
  });

  const { res, state } = createMockResponse();
  await handler.handler(
    { method: 'POST', body: { id: 2, method: 'ping' } } as Request,
    res
  );

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 401);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.UNAUTHORIZED]);
  assert.equal(payload.error.message, 'nope');
});

test('handles msgpack body when provided as Buffer', async () => {
  const codec = new MsgpackRpc();
  const router = new RpcRouter({ codec });
  router.on('ping', NoParams, () => 'pong');

  const handler = new ExpressHandler({
    router,
    createState: () => ({}),
  });

  const { res, state } = createMockResponse();
  const body = codec.encodeRequest({ id: 1, method: 'ping' });

  await handler.handler(
    {
      method: 'POST',
      headers: { 'content-type': 'application/msgpack; charset=utf-8' },
      body,
    } as unknown as Request & { body: Buffer },
    res as Response
  );

  const payload = (await codec.decode(state.body)) as RpcPayload;
  assert.equal(state.statusCode, 200);
  assert.ok('result' in payload);
  assert.equal((payload as any).result, 'pong');
});

test('handles msgpack body read from raw stream', async () => {
  const codec = new MsgpackRpc();
  const router = new RpcRouter({ codec });
  router.on('ping', NoParams, () => 'pong');

  const handler = new ExpressHandler({
    router,
    createState: () => ({}),
  });

  const { res, state } = createMockResponse();

  const listeners: Record<string, Array<(...args: any[]) => void>> = {};
  const req = {
    method: 'POST',
    headers: { 'content-type': 'application/msgpack; charset=utf-8' },
    on(event: string, listener: (...args: any[]) => void) {
      listeners[event] = listeners[event] ?? [];
      listeners[event].push(listener);
    },
  } as unknown as Request;

  const sendRaw = async () => {
    const body = await codec.encodeRequest({ id: 1, method: 'ping' });
    (listeners['data'] ?? []).forEach((fn) => fn(body));
    (listeners['end'] ?? []).forEach((fn) => fn());
  };

  const promise = handler.handler(req, res as Response);
  await sendRaw();
  await promise;

  const payload = (await codec.decode(state.body)) as RpcPayload;
  assert.equal(state.statusCode, 200);
  assert.ok('result' in payload);
  assert.equal((payload as any).result, 'pong');
});
