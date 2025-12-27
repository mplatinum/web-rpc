const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const { RpcRouter, MsgpackRpc, ExpressHandler, WsTransport, RpcError, RpcErrors } = require('@mplatinum/web-rpc');

const PORT = process.env.PORT || 3000;
const RPC_PATH = '/rpc';
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const DIST_DIR = path.join(__dirname, '..', '..', 'dist');
const MSGPACK_DIR = path.join(__dirname, '..', '..', 'node_modules', '@msgpack', 'msgpack', 'dist.es5+esm');

const msgpackCodec = new MsgpackRpc();
const router = new RpcRouter({
  codec: msgpackCodec,
  transport: new WsTransport({ closeOnParseError: true }),
  onError: err => console.error('[router]', err)
});

router.on('ping', () => {
  return ({ message: 'pong', at: new Date().toISOString() })
});

router.on('sum', (_state, params) => {
  const { a, b } = params || {};
  const left = Number(a);
  const right = Number(b);
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'Expected numbers { a, b }' });
  }
  return { total: left + right };
});

router.on('echo', (state, params) => ({
  received: params ?? null,
  via: state.source
}));

router.on('set-user', (state, params) => {
  const name = params && typeof params.name === 'string' ? params.name.trim() : '';
  if (!name) {
    return new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'Expected { name: string }' });
  }
  state.user = name;
  return { user: state.user };
});

router
  .protected(state => !!state.user)
  .on('whoami', state => ({
    user: state.user
  }));

const app = express();
const isMsgpack = req => (req.headers['content-type'] || '').toLowerCase().startsWith('application/msgpack');
app.use(express.raw({ type: isMsgpack }));
app.use(express.json());

const expressHandler = new ExpressHandler({
  router,
  createState: req => ({
    source: 'http',
    user: req.header('x-demo-user') ?? null
  })
});

app.post(RPC_PATH, expressHandler.handler);
//app.use('/', express.static(DIST_ESM_DIR));
app.use('/vendor/msgpack', express.static(MSGPACK_DIR));
app.use('/', express.static(CLIENT_DIR));
app.use('/dist', express.static(DIST_DIR));

const server = app.listen(PORT, () => {
  console.log(`[http] listening on http://localhost:${PORT}`);
  console.log(`[http] rpc endpoint: http://localhost:${PORT}${RPC_PATH}`);
});

const wss = new WebSocketServer({ server });
const sockets = new Set();

wss.on('connection', socket => {
  sockets.add(socket);
  const state = { source: 'ws', user: null };
  const handler = router.newHandler(socket, state);

  handler.notifyClient('server-ready', { message: 'connected to RPC demo server' });

  socket.on('error', err => console.error('[ws] error', err));
  socket.on('close', () => sockets.delete(socket));
});

process.on('SIGINT', () => {
  console.log('Shutting down server...');
  for (const ws of sockets) {
    try {
      ws.terminate();
    } catch (err) {
      console.error('[ws] terminate error', err);
    }
  }

  wss.close(() => {
    server.close(() => process.exit(0));
  });
});
