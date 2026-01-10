# @mplatinum/react-web-rpc

React hooks around the @mplatinum/web-rpc HTTP and WebSocket clients.

## Dependencies

Add `@msgpack/msgpack` if you want MsgpackRpc, and `ws` only when you need a WebSocket polyfill in non-browser environments.

## Hooks

- `useRpcHttp({ endpoint, codec?, fetchImpl?, defaultTimeoutMs?, getAuthToken?, schemas? })` returns `{ client, call, notify }`.
- `useRpcWebSocket({ url, protocol?, codec?, defaultTimeoutMs?, autoConnect?, schemas?, notificationHandlers?, notificationSchemas?, notificationFallback?, onNotification?, onAutoConnectError? })` returns `{ client, connect, disconnect, call, notify, connected, status }`.

## Example

```tsx
import { useEffect, useMemo } from 'react';
import { MsgpackRpc } from '@mplatinum/web-rpc/client';
import { useRpcHttp, useRpcWebSocket } from '@mplatinum/react-web-rpc';
import { z } from 'zod';

const ResponseSchemas = { sum: z.object({ total: z.number() }) };
const NotificationSchemas = {
  'server-ready': z.object({ message: z.string() }),
};

export function Demo() {
  const codec = useMemo(() => new MsgpackRpc(), []);
  const http = useRpcHttp({
    endpoint: '/rpc',
    codec,
    schemas: ResponseSchemas,
  });
  const ws = useRpcWebSocket({
    url: 'ws://localhost:3000',
    protocol: 'msgpack',
    codec,
    schemas: ResponseSchemas,
    notificationHandlers: {
      'server-ready': (params) => console.log(params.message),
    },
    notificationSchemas: NotificationSchemas,
  });

  useEffect(() => {
    void ws.connect();
    return () => ws.disconnect();
  }, [ws]);

  return (
    <button
      onClick={async () => {
        const sum = await http.call('sum', { a: 1, b: 2 });
        await ws.notify('set-user', { name: 'ada' });
        console.log(sum);
      }}
    >
      Run
    </button>
  );
}
```

Notes

- React strict mode mounts twice; the initial WebSocket attempt may log an interrupted connection. It is safe to ignore in development.
- Pass schema maps to validate responses and notifications; omit them for untyped payloads.
