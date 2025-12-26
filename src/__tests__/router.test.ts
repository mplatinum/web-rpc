import assert from 'node:assert/strict';
import test from 'node:test';
import { JsonRpc } from '../codec';
import { RpcError, RpcErrors } from '../errors';
import { RpcRouter } from '../router';

test('throws when method is not registered', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });

  await assert.rejects(
    () => router.call('missing', {}, null),
    (err: unknown) => err instanceof RpcError && err.error === RpcErrors.METHOD_NOT_FOUND
  );
});

test('invokes registered handler with state', async () => {
  const router = new RpcRouter<{ count: number }>({ codec: new JsonRpc() });
  router.on('increment', state => {
    state.count += 1;
    return state.count;
  });

  const state = { count: 0 };
  const result = await router.call('increment', state, {});

  assert.equal(result, 1);
  assert.equal(state.count, 1);
});

test('enforces protected predicate', async () => {
  const router = new RpcRouter<{ user?: string }>({ codec: new JsonRpc() });
  router.protected(state => Boolean(state.user)).on('secure', () => 'ok');

  await assert.rejects(
    () => router.call('secure', {}, null),
    (err: unknown) => err instanceof RpcError && err.error === RpcErrors.UNAUTHORIZED
  );

  const result = await router.call('secure', { user: 'alice' }, null);
  assert.equal(result, 'ok');
});

test('bubbles RpcError returned by handler', async () => {
  const router = new RpcRouter({ codec: new JsonRpc() });
  router.on('fails', () => new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'bad' }));

  await assert.rejects(
    () => router.call('fails', {}, null),
    (err: unknown) => err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('wraps unknown errors and calls onError hook', async () => {
  let captured: unknown;
  const router = new RpcRouter({
    codec: new JsonRpc(),
    onError: err => {
      captured = err;
    }
  });

  router.on('boom', () => {
    throw new Error('kaboom');
  });

  await assert.rejects(
    () => router.call('boom', {}, null),
    (err: unknown) => err instanceof RpcError && err.error === RpcErrors.INTERNAL_ERROR
  );

  assert.ok(captured instanceof Error);
});
