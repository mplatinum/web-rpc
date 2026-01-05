import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { JsonRpc, type RpcPayload } from '@mplatinum/web-rpc';
import { RpcWebsocketClient, type BrowserCodec, type CallOptions } from '@mplatinum/web-rpc/client';
import { type z, type ZodType } from 'zod';

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

export type UseRpcWebSocketOptions = {
  url: string;
  protocols?: string | string[];
  codec?: BrowserCodec;
  defaultTimeoutMs?: number;
  autoConnect?: boolean;
  storeNotifications?: number;
  onNotification?: (payload: RpcPayload) => void;
};

export type RpcNotification = {
  at: number;
  payload: RpcPayload;
};

export type RpcWebSocketState = {
  status: WsStatus;
  lastError?: unknown;
  notifications: RpcNotification[];
};

const defaultState: RpcWebSocketState = {
  status: 'idle',
  notifications: []
};
const createDefaultState = (): RpcWebSocketState => ({
  status: 'idle',
  notifications: []
});

const MAX_NOTIFICATIONS = 20;

export const useRpcWebSocket = (options: UseRpcWebSocketOptions) => {
  const { url, protocols, autoConnect = true, codec = new JsonRpc(), defaultTimeoutMs, onNotification } = options;

  const maxNotifications = useMemo(
    () => options.storeNotifications ?? MAX_NOTIFICATIONS,
    [options.storeNotifications]
  );

  const clientRef = useRef<RpcWebsocketClient | null>(null);
  const mountedRef = useRef(true);
  const [state, setState] = useState<RpcWebSocketState>(createDefaultState);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const setSafeState = useCallback(
    (updater: (prev: RpcWebSocketState) => RpcWebSocketState) => {
      if (!mountedRef.current) return;
      setState(updater);
    },
    []
  );

  const handleNotification = useCallback(
    (payload: RpcPayload) => {
      onNotification?.(payload);
      setSafeState(prev => {
        const next = [...prev.notifications, { at: Date.now(), payload }];
        while (next.length > maxNotifications) next.shift();
        return { ...prev, notifications: next };
      });
    },
    [maxNotifications, onNotification, setSafeState]
  );

  const disconnect = useCallback(() => {
    const client = clientRef.current;
    if (!client) return;
    client.onNotification = undefined;
    client.onError = undefined;
    client.onStateChange = undefined;
    clientRef.current = null;
    client.close();
    setSafeState(prev => ({ ...prev, status: 'closed' }));
  }, [setSafeState]);

  const connect = useCallback(async () => {
    if (!url) throw new Error('WebSocket url is required');
    if (clientRef.current) return clientRef.current;

    const socket = new WebSocket(url, protocols);
    const client = new RpcWebsocketClient(socket, { codec, defaultTimeoutMs });

    client.onNotification = handleNotification;
    client.onError = err => setSafeState(prev => ({ ...prev, lastError: err }));
    client.onStateChange = nextState => {
      setSafeState(prev => ({ ...prev, status: nextState }));
      if (nextState === 'closed' || nextState === 'error') {
        clientRef.current = null;
      }
    };

    setSafeState(prev => ({ ...prev, status: 'connecting', lastError: undefined }));
    try {
      await client.connect();
      clientRef.current = client;
      setSafeState(prev => ({ ...prev, status: 'open' }));
      return client;
    } catch (err) {
      socket.close();
      setSafeState(prev => ({ ...prev, status: 'error', lastError: err }));
      throw err;
    }
  }, [codec, defaultTimeoutMs, handleNotification, protocols, setSafeState, url]);

  const requireClient = useCallback(
    async () => {
      if (clientRef.current) return clientRef.current;
      if (!autoConnect) throw new Error('WebSocket is not connected');
      return await connect();
    },
    [autoConnect, connect]
  );

  const call = useCallback(
    async <TSchema extends ZodType>(
      method: string,
      params: unknown,
      opts?: CallOptions<TSchema>
    ): Promise<TSchema extends ZodType ? z.infer<TSchema> : unknown> => {
      const client = await requireClient();
      return client.call(method, params, opts);
    },
    [requireClient]
  );

  const notify = useCallback(
    async (method: string, params: unknown) => {
      const client = await requireClient();
      client.notify(method, params);
    },
    [requireClient]
  );

  const resetNotifications = useCallback(
    () => setSafeState(prev => ({ ...prev, notifications: [] })),
    [setSafeState]
  );

  useEffect(() => {
    if (!autoConnect) return;
    void connect();
    return () => disconnect();
  }, [autoConnect, connect, disconnect]);

  useEffect(
    () => () => {
      disconnect();
    },
    [disconnect, url]
  );

  return {
    client: clientRef.current,
    connect,
    disconnect,
    call,
    notify,
    resetNotifications,
    connected: state.status === 'open',
    ...state
  };
};

export type UseRpcWebSocket = ReturnType<typeof useRpcWebSocket>;
