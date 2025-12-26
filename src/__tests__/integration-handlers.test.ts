import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import { BrowserRpcClient } from '../client';
import { RpcHttpClient } from '../client/http';
import { JsonRpc } from '../codec';
import { RpcError, RpcErrors } from '../errors';
import { RpcRouter } from '../router';
import { ExpressHandler } from '../express';
import { WsHandler } from '../ws';

test('RpcHttpClient integrates with ExpressHandler', async t => {
  const codec = new JsonRpc();
  const router = new RpcRouter<{ user: string }>({ codec });
  router.on('hello', (state, params: any) => `hello ${params.name} from ${state.user}`);

  const handler = new ExpressHandler({
    router,
    createState: req => ({ user: String(req.headers['x-user'] ?? 'anon') })
  });

  const app = express();
  app.use(express.json());
  app.post('/rpc', handler.handler);

  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  const client = new RpcHttpClient({
    endpoint: `http://127.0.0.1:${port}/rpc`,
    fetchImpl: fetch as any,
    codec
  });

  const result = await client.call('hello', { name: 'Ada' });
  assert.equal(result, 'hello Ada from anon');

  await assert.rejects(
    () => client.call('missing', {}),
    (err: unknown) => err instanceof RpcError && err.error === RpcErrors.METHOD_NOT_FOUND
  );
});

test('BrowserRpcClient integrates with WsHandler', async t => {
  const codec = new JsonRpc();
  const router = new RpcRouter<{ calls: number }>({ codec });
  router.on('sum', (_state, params: any) => params.a + params.b);

  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => wss.close());
  await once(wss, 'listening');

  wss.on('connection', socket => {
    const handler = new WsHandler(router, socket as any, { calls: 0 });
    handler.notifyClient('welcome', { ok: true });
  });

  const { port } = wss.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  t.after(() => ws.close());

  const client = new BrowserRpcClient(ws as any, { codec, defaultTimeoutMs: 500 });
  const notifications: any[] = [];
  client.onNotification = payload => notifications.push(payload);

  await client.connect();
  const sum = await client.call('sum', { a: 2, b: 3 });
  assert.equal(sum, 5);

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(notifications.length > 0);
  assert.equal((notifications[0] as any).method, 'welcome');

  client.close();
});
