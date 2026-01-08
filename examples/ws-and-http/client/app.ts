import { RpcWebsocketClient, MsgpackRpc } from '@mplatinum/web-rpc/client';
import { RpcHttpClient } from '@mplatinum/web-rpc/client/http';
import type { RpcPayload } from '@mplatinum/web-rpc';
import {
  RequestSchemas,
  type RpcParams,
  ResponseSchemas,
  NotificationSchemas,
  type RpcNotification,
} from '../server/types';
type RpcMethod = keyof RpcParams;
type LogEntryType = 'request' | 'response' | 'notify' | 'error';
type Method = keyof RequestSchemas;

const getElement = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing element #${id}`);
  }
  return el as T;
};

const httpEndpoint = getElement<HTMLInputElement>('http-endpoint');
const httpMethod = getElement<HTMLInputElement>('http-method');
const httpParams = getElement<HTMLInputElement>('http-params');
const httpCallBtn = getElement<HTMLButtonElement>('http-call');
const httpNotifyBtn = getElement<HTMLButtonElement>('http-notify');

const wsUrl = getElement<HTMLInputElement>('ws-url');
const wsMethod = getElement<HTMLInputElement>('ws-method');
const wsParams = getElement<HTMLInputElement>('ws-params');
const wsConnect = getElement<HTMLButtonElement>('ws-connect');
const wsDisconnect = getElement<HTMLButtonElement>('ws-disconnect');
const wsCallBtn = getElement<HTMLButtonElement>('ws-call');
const wsNotifyBtn = getElement<HTMLButtonElement>('ws-notify');
const wsStatus = getElement<HTMLSpanElement>('ws-status');
const wsDot = getElement<HTMLDivElement>('ws-dot');

const logEl = getElement<HTMLDivElement>('log');

let wsClient: RpcWebsocketClient | null = null;
const rpcCodec = new MsgpackRpc();

const isRpcMethod = (method: string): method is RpcMethod =>
  method in RequestSchemas;

const formatTime = (): string => new Date().toLocaleTimeString();

function log(type: LogEntryType, message: string, payload?: unknown): void {
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  const time = document.createElement('div');
  time.className = 'time';
  time.textContent = formatTime();
  const label = document.createElement('div');
  label.innerHTML = `<span class="label">${type}</span>${message}`;
  entry.appendChild(time);
  entry.appendChild(label);

  if (payload !== undefined) {
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.margin = '6px 0 0';
    try {
      pre.textContent =
        typeof payload === 'string'
          ? payload
          : JSON.stringify(payload, null, 2);
    } catch {
      pre.textContent = String(payload);
    }
    entry.appendChild(pre);
  }

  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
}

function parseJson(input: string): unknown {
  const trimmed = input.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Params must be valid JSON: ${message}`);
  }
}

function validateParams(method: string, params: unknown): unknown {
  if (!isRpcMethod(method)) return params;
  const parsed = RequestSchemas[method].safeParse(params);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
}

async function doHttpCall(isNotify: boolean): Promise<void> {
  const endpoint = httpEndpoint.value.trim();
  const method = httpMethod.value.trim() as Method;
  if (!endpoint || !method) {
    log('error', 'HTTP endpoint and method are required');
    return;
  }

  let params: unknown;
  try {
    params = validateParams(method, parseJson(httpParams.value));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log('error', message);
    return;
  }

  const client = new RpcHttpClient({
    endpoint,
    codec: rpcCodec,
    fetchImpl: (...args) => fetch(...args),
  });

  log('request', `HTTP ${isNotify ? 'notify' : 'call'} ${method}`, {
    method,
    params,
  });

  try {
    if (isNotify) {
      await client.notify(method, params);
      log('response', `HTTP notification sent ${method}`);
      return;
    }

    const result = await client.call(method, params, {
      schema: ResponseSchemas[method],
    });
    log('response', `HTTP result for ${method}`, result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log('error', 'HTTP request failed', message);
  }
}

httpCallBtn.addEventListener('click', () => doHttpCall(false));
httpNotifyBtn.addEventListener('click', () => doHttpCall(true));

function setWsState(state: 'open' | 'closed' | 'error' | 'disconnected'): void {
  wsStatus.textContent = state;
  wsDot.classList.toggle('ok', state === 'open');
  wsDot.classList.toggle('bad', state === 'error' || state === 'closed');
}

wsConnect.addEventListener('click', async () => {
  if (wsClient) {
    log('error', 'WebSocket already connected');
    return;
  }

  const socket = new WebSocket(wsUrl.value.trim(), 'msgpack');
  socket.binaryType = 'arraybuffer';

  wsClient = new RpcWebsocketClient(socket, {
    codec: rpcCodec,
    defaultTimeoutMs: 5000,
  });

  wsClient.onNotification({
    handlers: {
      'server-ready': (params) => {
        log('notify', `server -> client server-ready`, params);
      },
    },
    schemas: NotificationSchemas,
  });

  wsClient.onStateChange = (state: 'open' | 'closed' | 'error') => {
    setWsState(state);
    if (state === 'closed' || state === 'error') {
      wsClient = null;
    }
  };

  try {
    await wsClient.connect();
    setWsState('open');

    log('response', 'WebSocket connected');
  } catch (err) {
    setWsState('error');
    const message = err instanceof Error ? err.message : String(err);
    log('error', 'Failed to connect WebSocket', message);
    wsClient = null;
  }
});

wsDisconnect.addEventListener('click', () => {
  if (wsClient) {
    wsClient.close();
    wsClient = null;
    setWsState('closed');
    log('response', 'WebSocket disconnected');
  }
});

async function doWsCall(isNotify: boolean): Promise<void> {
  if (!wsClient) {
    log('error', 'Connect the WebSocket first');
    return;
  }

  const method = wsMethod.value.trim() as Method;
  if (!method) {
    log('error', 'Method is required for WebSocket call');
    return;
  }

  let params: unknown;
  try {
    params = validateParams(method, parseJson(wsParams.value));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log('error', message);
    return;
  }

  log('request', `WS ${isNotify ? 'notify' : 'call'} ${method}`, params);

  try {
    if (isNotify) {
      wsClient.notify(method, params);
      log('response', `Sent notification ${method}`);
    } else {
      const result = await wsClient.call(method, params, {
        schema: ResponseSchemas[method],
      });
      log('response', `WS result for ${method}`, result);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log('error', `WebSocket ${method} failed`, message);
  }
}

wsCallBtn.addEventListener('click', () => doWsCall(false));
wsNotifyBtn.addEventListener('click', () => doWsCall(true));

document.querySelectorAll<HTMLButtonElement>('.quick').forEach((btn) => {
  btn.addEventListener('click', () => {
    wsMethod.value = btn.dataset.method ?? '';
    wsParams.value = btn.dataset.params ?? '';
  });
});

setWsState('disconnected');
