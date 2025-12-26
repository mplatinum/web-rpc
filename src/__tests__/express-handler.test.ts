import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { ExpressHandler } from '../express';
import { JsonRpc, RpcPayload } from '../codec';
import { RpcError, RpcErrors, JsonRpcErrorCodes } from '../errors';
import { RpcRouter } from '../router';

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
    }
  };

  return { res: res as Response, state };
};

const decodeBody = (state: MockResponseState): RpcPayload => {
  assert.ok(typeof state.body === 'string', 'response body should be a string');
  return JSON.parse(state.body) as RpcPayload;
};

test('rejects non-POST requests', async () => {
  const handler = new ExpressHandler({
    router: new RpcRouter({ codec: new JsonRpc() }),
    createState: () => ({})
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'GET', body: {} } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 405);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.METHOD_NOT_FOUND]);
});

test('returns parse error when body is missing', async () => {
  const handler = new ExpressHandler({
    router: new RpcRouter({ codec: new JsonRpc() }),
    createState: () => ({})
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
    createState: () => ({})
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { id: {}, method: 123 } } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 400);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.INVALID_REQUEST]);
});

test('handles successful RPC call', async () => {
  const router = new RpcRouter<{ called: boolean }>({ codec: new JsonRpc() });
  router.on('ping', state => {
    state.called = true;
    return 'pong';
  });

  const handler = new ExpressHandler({
    router,
    createState: () => ({ called: false })
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { id: 1, method: 'ping' } } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 200);
  assert.ok('result' in payload);
  assert.equal(payload.result, 'pong');
});

test('returns RpcError from router', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  router.on('danger', () => new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'nope' }));

  const handler = new ExpressHandler({
    router,
    createState: () => ({})
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { id: 'abc', method: 'danger' } } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 422);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.INVALID_PARAMS]);
});

test('supports notifications when allowed', async () => {
  const router = new RpcRouter<{ notified: boolean }>({ codec: new JsonRpc() });
  router.on('notify-me', state => {
    state.notified = true;
  });

  const handler = new ExpressHandler({
    router,
    createState: () => ({ notified: false })
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { method: 'notify-me' } } as Request, res);

  assert.equal(state.statusCode, 204);
  assert.equal(state.body, undefined);
  assert.equal(state.ended, true);
});

test('rejects notifications when disabled', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const handler = new ExpressHandler({
    router,
    createState: () => ({}),
    allowNotifications: false
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { method: 'notify-me' } } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 400);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.INVALID_REQUEST]);
});

test('wraps errors from createState', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  const handler = new ExpressHandler({
    router,
    createState: () => {
      throw new Error('boom');
    }
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { id: 7, method: 'ping' } } as Request, res);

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
    }
  });

  const { res, state } = createMockResponse();
  await handler.handler({ method: 'POST', body: { id: 2, method: 'ping' } } as Request, res);

  const payload = decodeBody(state);
  assert.equal(state.statusCode, 401);
  assert.ok('error' in payload);
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.UNAUTHORIZED]);
  assert.equal(payload.error.message, 'nope');
});
