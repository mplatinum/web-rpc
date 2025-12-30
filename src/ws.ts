import type { RpcCodec, RpcId, RpcPayload, RpcRequestPayload } from './codec';
import { RpcError, RpcErrors, rpcErrorFromJsonRpc } from './errors';
import type { RpcRouter, RpcTransport } from './router';

export type WsHandlerOptions<TState> = {
  closeOnParseError?: boolean;
  serverCallTimeoutMs?: number;
  codec?: RpcCodec;
};

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  timeout?: NodeJS.Timeout;
};

export type SocketLike = {
  readyState: number;
  send(data: unknown): void;
  close(code?: number, reason?: string): void;
  on?(event: 'message' | 'close' | 'error', listener: (...args: unknown[]) => void): void;
  addEventListener?(event: 'message' | 'close' | 'error', listener: (...args: unknown[]) => void): void;
};

export class WsHandler<TState> {
  private readonly router: RpcRouter<TState>;
  private readonly socket: SocketLike;
  private readonly state: TState;
  private readonly codec: RpcCodec;
  private readonly closeOnParseError: boolean;
  private readonly serverCallTimeoutMs: number;
  private readonly pending = new Map<RpcId, PendingCall>();
  private defaultHandler?: (data: unknown) => void;
  private nextId = 1;

  constructor(router: RpcRouter<TState>, socket: SocketLike, initialState: TState, options?: WsHandlerOptions<TState>) {
    this.router = router;
    this.socket = socket;
    this.state = initialState;
    this.codec = options?.codec ?? router.codec;
    this.closeOnParseError = options?.closeOnParseError ?? false;
    this.serverCallTimeoutMs = options?.serverCallTimeoutMs ?? 5000;

    this.bindSocket();
  }

  withDefault(fn: (data: unknown) => void): this {
    this.defaultHandler = fn;
    return this;
  }

  async callClient(method: string, params: unknown, opts?: { timeoutMs?: number; codec?: RpcCodec }): Promise<unknown> {
    const id = this.generateId();
    const codec = opts?.codec ?? this.codec;
    const timeoutMs = opts?.timeoutMs ?? this.serverCallTimeoutMs;
    const payload: RpcRequestPayload = { id, method, params };

    const encoded = codec.encodeRequest(payload);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC client call timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timeout });
      this.socket.send(encoded);
    });
  }

  notifyClient(method: string, params: unknown, codec?: RpcCodec): void {
    const payload: RpcRequestPayload = { method, params };
    this.socket.send((codec ?? this.codec).encodeRequest(payload));
  }

  private bindSocket(): void {
    const onMessage = (evt: unknown) => {
      const data = typeof evt === 'object' && evt !== null && 'data' in (evt as Record<string, unknown>)
        ? (evt as Record<string, unknown>).data
        : evt;
      this.handleMessage(data);
    };
    const onClose = () => this.cleanupPending(new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Socket closed' }));

    const add = this.socket.addEventListener ?? this.socket.on;
    if (add) {
      add.call(this.socket, 'message', onMessage);
      add.call(this.socket, 'close', onClose);
      add.call(this.socket, 'error', onClose);
      return;
    }

    throw new Error('Socket does not support event subscription');
  }

  private handleMessage(data: unknown): void {
    let payload: RpcPayload;
    try {
      payload = this.decode(data);
    } catch (err) {
      const rpcErr = err instanceof RpcError ? err : new RpcError({ error: RpcErrors.PARSE_ERROR, message: 'Parse error' });
      this.sendError(null, rpcErr);
      if (this.closeOnParseError) {
        this.socket.close(1002, 'Protocol error');
      }
      return;
    }

    if ('result' in payload || 'error' in payload) {
      const pending = this.pending.get(payload.id);
      if (!pending) {
        this.defaultHandler?.(data);
        return;
      }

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
      this.dispatchRequest(payload);
      return;
    }

    this.defaultHandler?.(data);
  }

  private async dispatchRequest(payload: RpcRequestPayload): Promise<void> {
    const { id, method, params } = payload;
    const isNotification = typeof id === 'undefined';
    try {
      const result = await this.router.call(method, this.state, params);
      if (isNotification) return;
      const response = this.codec.encodeResponse(id ?? null, result);
      this.socket.send(response);
    } catch (err) {
      const rpcErr =
        err instanceof RpcError ? err : new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Internal error' });
      if (!isNotification) {
        this.sendError(id ?? null, rpcErr);
      }
    }
  }

  private sendError(id: RpcId, error: RpcError): void {
    const encoded = this.codec.encodeError(id, error);
    this.socket.send(encoded);
  }

  private decode(data: unknown): RpcPayload {
    if (this.codec.decode) {
      return this.codec.decode(data);
    }

    if (typeof data === 'string') {
      return JSON.parse(data) as RpcPayload;
    }

    if (Buffer.isBuffer(data)) {
      return JSON.parse(data.toString('utf-8')) as RpcPayload;
    }

    throw new RpcError({ error: RpcErrors.PARSE_ERROR, message: 'Unable to decode payload' });
  }

  private generateId(): number {
    return this.nextId++;
  }

  private cleanupPending(err: unknown): void {
    for (const [id, pending] of this.pending.entries()) {
      if (pending.timeout) clearTimeout(pending.timeout);
      pending.reject(err);
      this.pending.delete(id);
    }
  }
}

export type WsTransportOptions<TState> = Omit<WsHandlerOptions<TState>, 'codec'>;

export class WsTransport<TState> implements RpcTransport<TState, SocketLike, WsHandler<TState>> {
  private readonly handlerOptions?: WsTransportOptions<TState>;

  constructor(options?: WsTransportOptions<TState>) {
    this.handlerOptions = options;
  }

  newHandler(router: RpcRouter<TState, any>, socket: SocketLike, state: TState): WsHandler<TState> {
    return new WsHandler(router, socket, state, { ...this.handlerOptions, codec: router.codec });
  }
}
