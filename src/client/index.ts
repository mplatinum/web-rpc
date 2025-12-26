import { RpcCodec, RpcId, RpcPayload, RpcRequestPayload } from '../codec';
import { RpcError, RpcErrors, rpcErrorFromJsonRpc } from '../errors';
import { normalizeToPromise, createTimeout } from '../utils';
export * from './codecs';

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  timeout?: NodeJS.Timeout;
  signal?: AbortSignal;
};

type Handler = (params: unknown) => unknown | Promise<unknown>;

type ReconnectConfig = {
  retries: number;
  backoffMs: number;
};

type SocketLike = {
  readyState: number;
  url?: string;
  protocols?: string | string[];
  send(data: unknown): void;
  close(code?: number, reason?: string): void;
  addEventListener?: (event: 'open' | 'close' | 'error' | 'message', listener: (...args: any[]) => void) => void;
  removeEventListener?: (event: 'open' | 'close' | 'error' | 'message', listener: (...args: any[]) => void) => void;
  on?: (event: 'open' | 'close' | 'error' | 'message', listener: (...args: any[]) => void) => void;
};

export type RpcClientOptions = {
  socket: SocketLike;
  codec: RpcCodec;
  reconnect?: ReconnectConfig;
  defaultTimeoutMs?: number;
  queuePendingDuringReconnect?: boolean;
  getAuthToken?: () => string | Promise<string>;
};

export type CallOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  codec?: RpcCodec;
};

export type NotifyOptions = {
  codec?: RpcCodec;
};

type Listener = () => void;
type ErrorListener = (err: unknown) => void;

export class RpcClient {
  private socket: SocketLike;
  private readonly codec: RpcCodec;
  private readonly reconnect?: ReconnectConfig;
  private readonly defaultTimeoutMs: number;
  private readonly queueDuringReconnect: boolean;
  private readonly getAuthToken?: () => string | Promise<string>;
  private readonly handlers = new Map<string, Handler>();
  private readonly pending = new Map<RpcId, PendingCall>();
  private readonly queue: { payload: RpcRequestPayload; codec: RpcCodec; resolve?: (v: unknown) => void; reject?: (e: unknown) => void; timeoutMs?: number; signal?: AbortSignal }[] =
    [];
  private nextId = 1;
  private reconnectAttempts = 0;
  private closed = false;

  private onOpenHandlers = new Set<Listener>();
  private onCloseHandlers = new Set<Listener>();
  private onErrorHandlers = new Set<ErrorListener>();
  private onReconnectAttemptHandlers = new Set<Listener>();

  constructor(options: RpcClientOptions) {
    this.socket = options.socket;
    this.codec = options.codec;
    this.reconnect = options.reconnect;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 5000;
    this.queueDuringReconnect = options.queuePendingDuringReconnect ?? true;
    this.getAuthToken = options.getAuthToken;

    this.bindSocket();
  }

  onOpen(listener: Listener): this {
    this.onOpenHandlers.add(listener);
    return this;
  }

  onClose(listener: Listener): this {
    this.onCloseHandlers.add(listener);
    return this;
  }

  onError(listener: ErrorListener): this {
    this.onErrorHandlers.add(listener);
    return this;
  }

  onReconnectAttempt(listener: Listener): this {
    this.onReconnectAttemptHandlers.add(listener);
    return this;
  }

  on(method: string, handler: Handler): this {
    this.handlers.set(method, handler);
    return this;
  }

  async call(method: string, params: unknown, opts?: CallOptions): Promise<unknown> {
    if (this.closed) throw new Error('Client is closed');
    const id = this.generateId();
    const codec = opts?.codec ?? this.codec;
    const payload: RpcRequestPayload = { id, method, params };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      (payload as Record<string, unknown>).authToken = token;
    }

    return new Promise((resolve, reject) => {
      const sendFn = () => {
        try {
          this.socket.send(codec.encodeRequest(payload));
        } catch (err) {
          reject(err);
          return;
        }

        const timeoutMs = opts?.timeoutMs ?? this.defaultTimeoutMs;
        const timeout = createTimeout(timeoutMs, err => {
          this.pending.delete(id);
          reject(err);
        });

        if (opts?.signal) {
          const onAbort = () => {
            clearTimeout(timeout);
            this.pending.delete(id);
            reject(new Error('Call aborted'));
          };
          opts.signal.addEventListener('abort', onAbort, { once: true });
        }

        this.pending.set(id, { resolve, reject, timeout, signal: opts?.signal });
      };

      if (this.isOpen()) {
        sendFn();
      } else if (this.queueDuringReconnect) {
        this.queue.push({ payload, codec, resolve, reject, timeoutMs: opts?.timeoutMs, signal: opts?.signal });
      } else {
        reject(new Error('Socket not connected'));
      }
    });
  }

  async notify(method: string, params: unknown, opts?: NotifyOptions): Promise<void> {
    const codec = opts?.codec ?? this.codec;
    const payload: RpcRequestPayload = { method, params };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      (payload as Record<string, unknown>).authToken = token;
    }

    const sendFn = () => this.socket.send(codec.encodeRequest(payload));
    if (this.isOpen()) {
      sendFn();
    } else if (this.queueDuringReconnect) {
      this.queue.push({ payload, codec });
    } else {
      throw new Error('Socket not connected');
    }
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.socket.close(code, reason);
    this.rejectPending(new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Client closed' }));
  }

  private bindSocket(): void {
    const onOpen = () => {
      this.reconnectAttempts = 0;
      this.onOpenHandlers.forEach(fn => fn());
      this.flushQueue();
    };

    const onClose = () => {
      this.onCloseHandlers.forEach(fn => fn());
      this.rejectPending(new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Connection closed' }));
      if (this.closed) return;
      this.tryReconnect();
    };

    const onError = (err: unknown) => this.onErrorHandlers.forEach(fn => fn(err));

    const onMessage = (event: any) => {
      const data = event?.data ?? event;
      this.handleMessage(data);
    };

    if (typeof this.socket.addEventListener === 'function') {
      this.socket.addEventListener('open', onOpen);
      this.socket.addEventListener('close', onClose);
      this.socket.addEventListener('error', onError);
      this.socket.addEventListener('message', onMessage);
    } else if (typeof this.socket.on === 'function') {
      this.socket.on('open', onOpen);
      this.socket.on('close', onClose);
      this.socket.on('error', onError);
      this.socket.on('message', onMessage);
    }
  }

  private async handleMessage(raw: unknown): Promise<void> {
    let payload: RpcPayload;
    try {
      payload = this.decode(raw);
    } catch (err) {
      this.onErrorHandlers.forEach(fn => fn(err));
      return;
    }

    if ('result' in payload || 'error' in payload) {
      const pending = this.pending.get(payload.id);
      if (!pending) return;
      if ('result' in payload) {
        pending.resolve(payload.result);
      } else {
        pending.reject(rpcErrorFromJsonRpc(payload.error));
      }
      if (pending.timeout) clearTimeout(pending.timeout);
      this.pending.delete(payload.id);
      return;
    }

    if ('method' in payload) {
      const handler = this.handlers.get(payload.method);
      if (!handler) {
        if (payload.id !== undefined) {
          this.socket.send(this.codec.encodeError(payload.id, new RpcError({ error: RpcErrors.METHOD_NOT_FOUND, message: 'Method not found' })));
        }
        return;
      }

      try {
        const result = await normalizeToPromise(handler(payload.params));
        if (payload.id !== undefined) {
          this.socket.send(this.codec.encodeResponse(payload.id, result));
        }
      } catch (err) {
        if (payload.id !== undefined) {
          const rpcErr =
            err instanceof RpcError ? err : new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Internal error' });
          this.socket.send(this.codec.encodeError(payload.id, rpcErr));
        }
      }
    }
  }

  private flushQueue(): void {
    while (this.queue.length) {
      const next = this.queue.shift();
      if (!next) break;
      const { payload, codec, resolve, reject, timeoutMs, signal } = next;
      const id = payload.id;
      const shouldTrack = typeof id !== 'undefined' && resolve && reject;
      const timeout = shouldTrack
        ? createTimeout(timeoutMs ?? this.defaultTimeoutMs, err => {
            if (id !== undefined) this.pending.delete(id);
            reject?.(err);
          })
        : undefined;

      if (signal && shouldTrack) {
        const onAbort = () => {
          if (timeout) clearTimeout(timeout);
          if (id !== undefined) this.pending.delete(id);
          reject?.(new Error('Call aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (id !== undefined && shouldTrack) {
        this.pending.set(id, { resolve: resolve ?? (() => {}), reject: reject ?? (() => {}), timeout, signal });
      }

      try {
        this.socket.send(codec.encodeRequest(payload));
      } catch (err) {
        if (timeout) clearTimeout(timeout);
        if (id !== undefined && shouldTrack) this.pending.delete(id);
        reject?.(err);
      }
    }
  }

  private tryReconnect(): void {
    if (!this.reconnect) return;
    if (this.reconnectAttempts >= this.reconnect.retries) return;
    this.reconnectAttempts += 1;
    this.onReconnectAttemptHandlers.forEach(fn => fn());

    setTimeout(() => {
      if (this.closed) return;
      const ctor = (this.socket as any).constructor as new (url: string, protocols?: string | string[]) => SocketLike;
      if (typeof ctor === 'function' && this.socket.url) {
        const nextSocket = new ctor(this.socket.url, this.socket.protocols);
        this.socket = nextSocket;
        this.bindSocket();
      }
    }, this.reconnect.backoffMs * this.reconnectAttempts);
  }

  private decode(data: unknown): RpcPayload {
    if (this.codec.decode) return this.codec.decode(data);
    if (typeof data === 'string') return JSON.parse(data) as RpcPayload;
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data)) return JSON.parse(data.toString('utf-8')) as RpcPayload;
    throw new RpcError({ error: RpcErrors.PARSE_ERROR, message: 'Unsupported payload' });
  }

  private generateId(): number {
    return this.nextId++;
  }

  private isOpen(): boolean {
    return this.socket.readyState === 1;
  }

  private rejectPending(err: unknown): void {
    for (const [id, pending] of this.pending.entries()) {
      if (pending.timeout) clearTimeout(pending.timeout);
      pending.reject(err);
      this.pending.delete(id);
    }
  }
}
