import path from 'path';
import express from 'express';
import type { IncomingMessage } from 'http';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { createRouter, MsgpackRpc, WsTransport, ExpressTransport } from '@mplatinum/web-rpc';

type RpcState = {
  source: 'http' | 'ws';
  user: string | null;
};

const PORT = Number(process.env.PORT) || 3000;
const RPC_PATH = '/rpc';
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const DIST_DIR = path.join(__dirname, '..', '..', 'dist');

const msgpackCodec = new MsgpackRpc();

const NoParams = z.unknown().optional();
const PingMessage = NoParams;
const SumMessage = z.object({
  a: z.number(),
  b: z.number()
});
const EchoMessage = z.unknown();
const SetUserMessage = z.object({
  name: z.string().trim().min(1)
});

const router = createRouter({
  codec: msgpackCodec,
  transport: {
    ws: new WsTransport<RpcState>({ closeOnParseError: true }),
    http: new ExpressTransport<RpcState>({
      path: RPC_PATH,
      createState: req => ({
        source: 'http',
        user: req.header('x-demo-user') ?? null
      })
    })
  },
  onError: err => console.error('[router]', err)
});

router.on('ping', PingMessage, (): { message: string; at: string } => ({
  message: 'pong',
  at: new Date().toISOString()
}));

router.on('sum', SumMessage, (_state, params) => ({ total: params.a + params.b }));

router.on('echo', EchoMessage, (state, params) => ({
  received: params,
  via: state.source
}));

router.on('set-user', SetUserMessage, (state, params) => {
  state.user = params.name;
  return { user: params.name };
});

router
  .protected(state => !!state.user)
  .on('whoami', NoParams, state => ({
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
  const handler = router.newHandler('ws', socket, state);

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
