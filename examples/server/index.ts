import path from 'path';
import express from 'express';
import type { IncomingMessage } from 'http';
import { WebSocketServer, type WebSocket } from 'ws';
import { RpcRouter, MsgpackRpc, WsTransport, RpcError, RpcErrors, ExpressTransport } from '@mplatinum/web-rpc';

type RpcState = {
  source: 'http' | 'ws';
  user: string | null;
};

const PORT = Number(process.env.PORT) || 3000;
const RPC_PATH = '/rpc';
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const DIST_DIR = path.join(__dirname, '..', '..', 'dist');

const msgpackCodec = new MsgpackRpc();
const router = new RpcRouter<RpcState>({
  codec: msgpackCodec,
  transport: {
    ws: new WsTransport({ closeOnParseError: true }),
    http: new ExpressTransport({
      path: RPC_PATH,
      createState: req => ({
        source: 'http',
        user: req.header('x-demo-user') ?? null
      })
    })
  },
  onError: err => console.error('[router]', err)
});

router.on('ping', (): { message: string; at: string } => ({
  message: 'pong',
  at: new Date().toISOString()
}));

router.on('sum', (_state, params: unknown) => {
  const { a, b } = (params ?? {}) as { a?: unknown; b?: unknown };
  const left = Number(a);
  const right = Number(b);
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'Expected numbers { a, b }' });
  }
  return { total: left + right };
});

router.on('echo', (state, params: unknown) => ({
  received: params ?? null,
  via: state.source
}));

router.on('set-user', (state, params: unknown) => {
  const maybeName = (params as { name?: unknown } | null | undefined)?.name;
  const name = typeof maybeName === 'string' ? maybeName.trim() : '';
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

const isMsgpack = (req: IncomingMessage): boolean => {
  const contentType = req.headers['content-type'];
  const header = Array.isArray(contentType) ? contentType[0] : contentType ?? '';
  return header.toLowerCase().startsWith('application/msgpack');
};

app.use(express.raw({ type: isMsgpack }));
app.use(express.json());

app.use('/', express.static(CLIENT_DIR));
app.use('/dist', express.static(DIST_DIR));

router.newHandler('http', app);

const server = app.listen(PORT, () => {
  console.log(`[http] listening on http://localhost:${PORT}`);
  console.log(`[http] rpc endpoint: http://localhost:${PORT}${RPC_PATH}`);
});

const wss = new WebSocketServer({ server });
const sockets = new Set<WebSocket>();

wss.on('connection', socket => {
  sockets.add(socket);
  const state: RpcState = { source: 'ws', user: null };
  const handler = router.newHandler(socket, state) as { notifyClient: (method: string, params: unknown) => void };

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
