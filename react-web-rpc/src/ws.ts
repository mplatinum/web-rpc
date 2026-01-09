import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { JsonRpc, type RpcPayload } from "@mplatinum/web-rpc";
import {
  RpcWebsocketClient,
  type BrowserCodec,
  type NotificationHandlerMap,
} from "@mplatinum/web-rpc/client";
import { type ZodType } from "zod";

export type WsStatus = "idle" | "connecting" | "open" | "closed" | "error";

type SchemaMap = Record<string, ZodType>;

export type UseRpcWebSocketOptions<
  TResponseSchemas extends SchemaMap | undefined = undefined,
  TNotificationSchemas extends SchemaMap = SchemaMap
> = {
  url: string;
  protocol?: string;
  codec?: BrowserCodec;
  defaultTimeoutMs?: number;
  autoConnect?: boolean;
  storeNotifications?: number;
  onNotification?: (payload: RpcPayload) => void | Promise<void>;
  notificationHandlers?: NotificationHandlerMap<TNotificationSchemas>;
  notificationSchemas?: TNotificationSchemas;
  notificationFallback?: (payload: RpcPayload) => void | Promise<void>;
  schemas?: TResponseSchemas;
  onAutoConnectError?: (err: unknown) => void;
};

export type RpcNotification = {
  at: number;
  payload: RpcPayload;
};

export type RpcWebSocketState = {
  status: WsStatus;
};

const createDefaultState = (): RpcWebSocketState => ({
  status: "idle",
});

const normalizeError = (err: unknown): Error => {
  if (err instanceof Error) return err;
  if (typeof err === "string") return new Error(err);
  if (typeof CloseEvent !== "undefined" && err instanceof CloseEvent) {
    const reason = err.reason ? `: ${err.reason}` : "";
    return new Error(`WebSocket closed (${err.code})${reason}`);
  }
  if (typeof Event !== "undefined" && err instanceof Event) {
    return new Error(`WebSocket error (${err.type})`);
  }
  if (
    err &&
    typeof err === "object" &&
    "message" in (err as any) &&
    typeof (err as any).message === "string"
  ) {
    return new Error((err as any).message);
  }
  return new Error("Unknown WebSocket error");
};

export const useRpcWebSocket = <
  TResponseSchemas extends SchemaMap | undefined = undefined,
  TNotificationSchemas extends SchemaMap = SchemaMap
>(
  options: UseRpcWebSocketOptions<TResponseSchemas, TNotificationSchemas>
) => {
  const {
    url,
    protocol,
    autoConnect,
    defaultTimeoutMs,
    onNotification,
    notificationHandlers,
    notificationSchemas,
    notificationFallback,
    schemas,
    onAutoConnectError,
  } = options;

  const codec = useMemo(() => options.codec ?? new JsonRpc(), [options.codec]);

  const clientRef = useRef<RpcWebsocketClient<TResponseSchemas> | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const connectPromiseRef =
    useRef<Promise<RpcWebsocketClient<TResponseSchemas>> | null>(null);
  const protocolRef = useRef<typeof protocol>(protocol);
  const notificationHandlersRef = useRef<
    NotificationHandlerMap<TNotificationSchemas> | undefined
  >(notificationHandlers);
  const notificationSchemasRef =
    useRef<TNotificationSchemas | undefined>(notificationSchemas);
  const notificationFallbackRef =
    useRef<typeof notificationFallback>(notificationFallback);
  const onNotificationRef = useRef<typeof onNotification>(onNotification);
  const onAutoConnectErrorRef =
    useRef<typeof onAutoConnectError>(onAutoConnectError);
  const mountedRef = useRef(false);
  const [state, setState] = useState<RpcWebSocketState>(createDefaultState);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    protocolRef.current = protocol;
    notificationHandlersRef.current = notificationHandlers;
    notificationSchemasRef.current = notificationSchemas;
    notificationFallbackRef.current = notificationFallback;
    onNotificationRef.current = onNotification;
    onAutoConnectErrorRef.current = onAutoConnectError;

    const client = clientRef.current;
    if (!client) return;

    if (notificationHandlers && notificationSchemas) {
      client.onNotification({
        handlers: notificationHandlers,
        schemas: notificationSchemas,
        fallback: notificationFallback,
      });
    } else if (onNotification) {
      client.onNotification(onNotification);
    }
  }, [
    notificationFallback,
    notificationHandlers,
    notificationSchemas,
    onNotification,
    protocol,
  ]);

  const setSafeState = useCallback(
    (updater: (prev: RpcWebSocketState) => RpcWebSocketState) => {
      if (!mountedRef.current) return;
      setState(updater);
    },
    []
  );

  const disconnect = useCallback(() => {
    const client = clientRef.current;
    const socket = socketRef.current;

    connectPromiseRef.current = null;
    clientRef.current = null;
    socketRef.current = null;

    if (client) {
      client.close();
    } else if (socket) {
      socket.close();
    }

    setSafeState((prev) => ({ ...prev, status: "closed" }));
  }, [setSafeState]);

  const connect = useCallback(async () => {
    if (!url) throw new Error("WebSocket url is required");
    if (clientRef.current) return clientRef.current;
    if (connectPromiseRef.current) return connectPromiseRef.current;

    const socket = new WebSocket(url, protocolRef.current);
    socketRef.current = socket;
    const client = new RpcWebsocketClient<TResponseSchemas>(socket, {
      codec,
      defaultTimeoutMs,
      schemas,
    });

    client.onError = (err) => {
      if (socketRef.current !== socket) return;
      throw err;
    };
    client.onStateChange = (nextState) => {
      setSafeState((prev) => ({ ...prev, status: nextState }));
      if (nextState === "closed" || nextState === "error") {
        clientRef.current = null;
        socketRef.current = null;
        connectPromiseRef.current = null;
      }
    };

    const currentHandlers = notificationHandlersRef.current;
    const currentSchemas = notificationSchemasRef.current;
    const currentFallback = notificationFallbackRef.current;
    const currentOnNotification = onNotificationRef.current;

    if (currentHandlers && currentSchemas) {
      client.onNotification({
        handlers: currentHandlers,
        schemas: currentSchemas,
        fallback: currentFallback,
      });
    } else if (currentOnNotification) {
      client.onNotification(currentOnNotification);
    }

    connectPromiseRef.current = (async () => {
      setSafeState((prev) => ({ ...prev, status: "connecting" }));
      try {
        await client.connect();
        clientRef.current = client;
        connectPromiseRef.current = null;
        setSafeState((prev) => ({ ...prev, status: "open" }));
        return client;
      } catch (err) {
        const normalized = normalizeError(err);
        socketRef.current = null;
        connectPromiseRef.current = null;
        socket.close();
        throw normalized;
      }
    })();
    return connectPromiseRef.current;
  }, [codec, defaultTimeoutMs, schemas, setSafeState, url]);

  const requireClient = useCallback(async () => {
    if (clientRef.current) return clientRef.current;
    if (!autoConnect) throw new Error("WebSocket is not connected");
    return await connect();
  }, [autoConnect, connect]);

  const call = useCallback(
    (async (...args: any[]) => {
      const client = await requireClient();
      return (client.call as any)(...args);
    }) as RpcWebsocketClient<TResponseSchemas>["call"],
    [requireClient]
  );

  const notify = useCallback(
    async (method: string, params: unknown) => {
      const client = await requireClient();
      client.notify(method, params);
    },
    [requireClient]
  );

  useEffect(() => {
    if (!autoConnect) return;
    const promise = connect();
    promise.catch((err) => {
      const normalized = normalizeError(err);
      onAutoConnectErrorRef.current?.(normalized);
      setSafeState((prev) => ({ ...prev, status: "error" }));
    });
    return () => disconnect();
  }, [autoConnect, connect, disconnect, setSafeState]);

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
    connected: state.status === "open",
    status: state.status,
  };
};

export type UseRpcWebSocket<
  TResponseSchemas extends SchemaMap | undefined = undefined,
  TNotificationSchemas extends SchemaMap = SchemaMap
> = ReturnType<
  typeof useRpcWebSocket<TResponseSchemas, TNotificationSchemas>
>;
