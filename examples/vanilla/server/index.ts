import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import type { IncomingMessage } from 'http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  createRouter,
  MsgpackRpc,
  WsTransport,
  ExpressTransport,
} from '@mplatinum/web-rpc';
import { RequestSchemas } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type RpcState = {
  source: 'http' | 'ws';
  user: string | null;
};

const PORT = Number(process.env.PORT) || 3000;
const RPC_PATH = '/rpc';
const CLIENT_DIR = path.join(__dirname, '..', '..', 'client');

console.log(CLIENT_DIR);
const msgpackCodec = new MsgpackRpc();

const getUserFromHeader = (req: IncomingMessage): string | null => {
  const header = req.headers['x-user'];
  if (Array.isArray(header)) return header[0] ?? null;
  return (header as string | undefined) ?? null;
};

const router = createRouter({
  codec: msgpackCodec,
  schemas: RequestSchemas,
  transport: {
    ws: new WsTransport<RpcState>({ sendParseErrors: true }),
    http: new ExpressTransport<RpcState>({
      createState: (req) => ({
        source: 'http',
        user: getUserFromHeader(req),
      }),
    }),
  },
});

router.on('ping', () => ({
  message: 'pong',
  at: new Date().toISOString(),
}));

router.on('sum', (_state, params) => ({
  total: params.a + params.b,
}));

router.on('echo', (state, params) => ({
  received: params,
  via: state.source,
}));

router.on('set-user', (state, params) => {
  state.user = params.name;
  return { user: params.name };
});

router
  .protected((state) => !!state.user)
  .on('whoami', (state) => ({
    user: state.user,
  }));

const app = express();

const isMsgpack = (req: IncomingMessage): boolean => {
  const contentType = req.headers['content-type'];
  const header = Array.isArray(contentType)
    ? contentType[0]
    : contentType ?? '';
  return header.toLowerCase().startsWith('application/msgpack');
};

app.use(express.raw({ type: isMsgpack }));
app.use(express.json());
app.post(RPC_PATH, router.newHandler('http'));
app.use('/', express.static(CLIENT_DIR));

const server = app.listen(PORT, () => {
  console.log(`[http] listening on http://localhost:${PORT}`);
  console.log(`[http] rpc endpoint: http://localhost:${PORT}${RPC_PATH}`);
});

const wss = new WebSocketServer({ server });
const sockets = new Set<WebSocket>();

wss.on('connection', (socket) => {
  sockets.add(socket);
  const state: RpcState = { source: 'ws', user: null };
  const handler = router.newHandler('ws', socket, state);

  handler.notifyClient('server-ready', {
    message: 'connected to RPC demo server',
  });

  socket.on('error', (err) => console.error('[ws] error', err));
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
