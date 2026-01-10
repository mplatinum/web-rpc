# Web RPC

TypeScript RPC toolkit for HTTP, WebSocket, and custom transports with pluggable codecs.

This library does not force you to use it for out-of-band communications. By default it can attach to a WebSocketServer or an Express server, and allows you to use the transport as you like out-of-band. You can also write your own transports.

JSON RPC 2.0 is the default codec if you don't specify one.

See also: [React hooks for this library](https://github.com/mplatinum/web-rpc/tree/main/react-web-rpc)

## Dependencies

After installing this library, install `@msgpack/msgpack` on both client and server if you want to use the msgpack codec. On the server, install `ws` if you want the WebSocket transport, and `express` if you want the Express transport.

## Server

```ts
import express from 'express'; // optional
import { WebSocketServer } from 'ws'; // optional
import { z } from 'zod';
import {
  createRouter,
  MsgpackRpc, // optional
  WsTransport, // optional
  ExpressTransport, // optional
  RpcErrors,
  RpcError,
} from '@mplatinum/web-rpc';

type State = { user: string | null };

const schemas = {
  sum: z.object({ a: z.number(), b: z.number() }),
  login: z.object({
    user: z.string().min(1),
    password: z.string().min(8),
  }),
  whoami: z.unknown().optional(),
};

const router = createRouter({
  codec: new MsgpackRpc(), // requires @msgpack/msgpack
  schemas, // state and params are inferred from the route name based on a zod schema
  transport: {
    // If you want to use the ws transport
    ws: new WsTransport<State>({ sendParseErrors: true }),
    // If you want to use the express transport
    http: new ExpressTransport<State>({
      createState: (req /* just a normal express req */) => ({
        user: Array.isArray(req.headers['x-user'])
          ? req.headers['x-user'][0] ?? null
          : (req.headers['x-user'] as string | undefined) ?? null,
      }),
    }),
  },
});

router.on('sum', (_state, params) => ({ total: params.a + params.b }));

router
  .on('login', (state, params) => {
    if (params.password !== 'mypassword') {
      throw new RpcError({
        error: RpcErrors.UNAUTHORIZED,
        message: 'invalid password',
      });
    }
    // this state is only useful for stateful transports, but you can set
    // headers or cookies client-side with the result of this function for
    // plain http requests
    state.user = params.user;
    return state.user;
  })
  // return undefined to pass the error as-is or return a new error to
  // send to the client
  .error((_state, _params, err) => console.error(err));

router
  // sends an unauthorized error to the client if the predicate fails
  .protected((state) => !!state.user)
  .on('whoami', (state) => ({
    user: state.user,
  }));

// If you want to use the express transport
const app = express();
app.use(express.raw({ type: () => true }));
app.post('/rpc', router.newHandler('http'));

const server = app.listen(3000, () => {
  console.log('http://localhost:3000');
});

// If you want to use the ws transport
const wss = new WebSocketServer({
  server, // remove this if you don't want express as a dependency
});

wss.on('connection', (socket) => {
  // newHandler automatically binds using the socket's methods, assuming that the object
  // has an `on` or `addEventListener` function
  const handler = router.newHandler('ws', socket, { user: null });
  handler.notifyClient('server-ready', { message: 'connected' });
});
```

- Register routes with `router.on(name, handler)`
- `router.protected` gates routes with a predicate; failed checks return an `UNAUTHORIZED` RpcError.
- `router.newHandler(name, ...)` builds handlers for configured transports. `WsHandler` and `WebTransportHandler` also support `notifyClient` and `callClient` for server-to-client RPC.

## HTTP client

```ts
import { RpcHttpClient, JsonRpc } from '@mplatinum/web-rpc/client/http';
import { z } from 'zod';

const client = new RpcHttpClient({
  endpoint: 'http://localhost:3000/rpc',
  codec: new JsonRpc(),
  fetchImpl: fetch,
  schemas: { sum: z.object({ total: z.number() }) },
});

const { total } = await client.call('sum', { a: 2, b: 3 });
const { user } = await client.call(
  'whoami',
  {},
  { headers: { 'x-user': 'ada' } }
);
await client.notify('my-notification', { something: 'value' });
```

Per-call options for `client.call` include `timeoutMs`, `signal`, `schema`, and `headers` (merged with the default `content-type` and any `Authorization` header from `getAuthToken`).

## WebSocket client

```ts
import { RpcWebsocketClient, MsgpackRpc } from '@mplatinum/web-rpc/client';
import { z } from 'zod';

const socket = new WebSocket('ws://localhost:3000', 'msgpack');
const client = new RpcWebsocketClient(socket, {
  codec: new MsgpackRpc(), // install @msgpack/msgpack
  schemas: {
    echo: z.object({ received: z.unknown(), via: z.string() }),
  },
});

client.onNotification({
  handlers: {
    'server-ready': (params) => console.log(params.message),
  },
  schemas: { 'server-ready': z.object({ message: z.string() }) },
});

await client.connect();
const echo = await client.call('echo', { message: 'hi' });
await client.notify('my-notification', { something: 'value' });
```

## Codecs and transports

- JSON RPC 2.0 is the default codec. MsgpackRpc follows msgpack-rpc frames and loads @msgpack/msgpack at runtime.
- ExpressTransport binds an HTTP endpoint; WsTransport wires to an existing `ws`/`WebSocket` server. WebTransportHandler works with any adapter that matches the stateful transport interface in src/transport.ts.
- Custom codecs or transports can be provided by implementing the interfaces in src/codec.ts and src/transport.ts.

## Objects and arguments

- `createRouter(opts)`
  - opts: `codec?`, `transport?`, `schemas?`
  - returns `RpcRouter`
- `RpcRouter(opts)`
  - same opts as `createRouter`
  - methods: `on(name, schema?, handler)`, `protected(predicate)`, `error(handler)`, `newHandler(name, ...transportArgs)`, `call(name, state, params)`
- `WsTransport(options?)`
  - options: `sendParseErrors?`, `serverCallTimeoutMs?`
  - method: `newHandler(router, socket, state)`
- `WsHandler(router, socket, initialState, options?)`
  - options: `sendParseErrors?`, `serverCallTimeoutMs?`
  - methods: `callClient(method, params, { codec?, timeoutMs? })`, `notifyClient(method, params, codec?)`, `withDefault(fn)`
- `ExpressTransport(options)`
  - options: `createState(req)`, `allowNotifications?`, `closeOnParseError?`
  - method: `newHandler(router)`
- `ExpressHandler(options)`
  - options: `router`, `createState(req)`, `allowNotifications?`, `closeOnParseError?`
  - handler: `handler(req, res)`
- `WebTransportHandler(router, statefulTransport, state, options?)`
  - options: `codec?`, `serverCallTimeoutMs?`
  - methods: `callClient(method, params, { codec?, timeoutMs? })`, `notifyClient(method, params, codec?)`
- `RpcHttpClient(options)`
  - options: `endpoint`, `fetchImpl`, `codec`, `defaultTimeoutMs?`, `getAuthToken?`, `schemas?`
  - methods: `call(method, params, { timeoutMs?, signal?, schema? })`, `notify(method, params, { codec? })`
- `RpcWebsocketClient(socket, options?)`
  - options: `codec?`, `defaultTimeoutMs?`, `schemas?`
  - methods: `connect()`, `close()`, `call(method, params, { timeoutMs?, schema? })`, `notify(method, params)`, `onNotification({ handlers, schemas, fallback? } or callback)`, `onStateChange?`, `onError?`
- `JsonRpc()`
  - no args
- `MsgpackRpc()`
  - no args; requires `@msgpack/msgpack` installed
