import type {
  RpcCodec,
  RpcId,
  RpcPayload,
  RpcRequestPayload,
} from './codec.js';
import {
  RpcError,
  RpcErrors,
  rpcErrorFromJsonRpc,
  toRpcError,
} from './errors.js';
import type { RpcRouter, RpcTransport } from './router.js';
import type { PendingServerCall, ServerCallOptions } from './transport.js';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export type WsHandlerOptions<TState> = {
  sendParseErrors?: boolean;
  serverCallTimeoutMs?: number;
};

export type SocketLike = {
  readyState: number;
  send(data: unknown): void;
  close(code?: number, reason?: string): void;
  on?(
    event: 'message' | 'close' | 'error',
    listener: (...args: unknown[]) => void
  ): void;
  addEventListener?(
    event: 'message' | 'close' | 'error',
    listener: (...args: unknown[]) => void
  ): void;
};

export class WsHandler<TState> {
  private readonly router: RpcRouter<TState>;
  private readonly socket: SocketLike;
  private readonly state: TState;
  private readonly codec: RpcCodec;
  private readonly sendParseErrors: boolean;
  private readonly serverCallTimeoutMs: number;
  private readonly pending = new Map<RpcId, PendingServerCall>();
  private defaultHandler?: (data: unknown) => void;
  private nextId = 1;

  constructor(
    router: RpcRouter<TState>,
    socket: SocketLike,
    initialState: TState,
    options?: WsHandlerOptions<TState>
  ) {
    this.router = router;
    this.socket = socket;
    this.state = initialState;
    this.codec = router.codec;
    this.sendParseErrors = options?.sendParseErrors ?? false;
    this.serverCallTimeoutMs = options?.serverCallTimeoutMs ?? 5000;

    this.bindSocket();
  }

  withDefault(fn: (data: unknown) => void): this {
    this.defaultHandler = fn;
    return this;
  }

  async callClient(
    method: string,
    params: unknown,
    opts?: ServerCallOptions
  ): Promise<unknown> {
    const id = this.generateId();
    const codec = opts?.codec ?? this.codec;
    const timeoutMs = opts?.timeoutMs ?? this.serverCallTimeoutMs;
    const payload: RpcRequestPayload = { id, method, params };

    const encoded = await codec.encodeRequest(payload);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC client call timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timeout });
      this.socket.send(encoded);
    });
  }

  async notifyClient(
    method: string,
    params: unknown,
    codec?: RpcCodec
  ): Promise<void> {
    const payload: RpcRequestPayload = { method, params };
    this.socket.send(await (codec ?? this.codec).encodeRequest(payload));
  }

  private bindSocket(): void {
    const onMessage = async (evt: unknown) => {
      const data =
        typeof evt === 'object' &&
        evt !== null &&
        'data' in (evt as Record<string, unknown>)
          ? (evt as Record<string, unknown>).data
          : evt;
      await this.handleMessage(data);
    };
    const onClose = () =>
      this.cleanupPending(
        new RpcError({
          error: RpcErrors.INTERNAL_ERROR,
          message: 'Socket closed',
        })
      );

    const add = this.socket.addEventListener ?? this.socket.on;
    if (add) {
      add.call(this.socket, 'message', onMessage);
      add.call(this.socket, 'close', onClose);
      add.call(this.socket, 'error', onClose);
      return;
    }

    throw new Error('Socket does not support event subscription');
  }

  private async handleMessage(data: unknown): Promise<void> {
    let payload: RpcPayload;
    try {
      payload = await this.decode(data);
    } catch (err) {
      if (this.sendParseErrors) {
        const rpcErr =
          err instanceof RpcError
            ? err
            : new RpcError({
                error: RpcErrors.PARSE_ERROR,
                message: 'Parse error',
              });
        this.sendError(null, rpcErr);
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
      const response = await this.codec.encodeResponse(id ?? null, result);
      this.socket.send(response);
    } catch (err) {
      const rpcErr = toRpcError(err);
      if (!isNotification) {
        await this.sendError(id ?? null, rpcErr);
      }
    }
  }

  private async sendError(id: RpcId, error: RpcError): Promise<void> {
    const encoded = await this.codec.encodeError(id, error);
    this.socket.send(encoded);
  }

  private async decode(data: unknown): Promise<RpcPayload> {
    if (this.codec.decode) {
      return this.codec.decode(data);
    }

    if (typeof data === 'string') {
      return JSON.parse(data) as RpcPayload;
    }

    if (Buffer.isBuffer(data)) {
      return JSON.parse(data.toString('utf-8')) as RpcPayload;
    }

    throw new RpcError({
      error: RpcErrors.PARSE_ERROR,
      message: 'Unable to decode payload',
    });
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

export type WsTransportOptions<TState> = WsHandlerOptions<TState>;

export class WsTransport<TState>
  implements RpcTransport<TState, [SocketLike, TState], WsHandler<TState>>
{
  private readonly handlerOptions?: WsTransportOptions<TState>;

  constructor(options?: WsTransportOptions<TState>) {
    this.handlerOptions = options;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  newHandler(
    router: RpcRouter<TState, any>,
    socket: SocketLike,
    state: TState
  ): WsHandler<TState> {
    return new WsHandler(router, socket, state, { ...this.handlerOptions });
  }
}
