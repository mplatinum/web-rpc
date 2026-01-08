import { RpcCodec, RpcId, RpcPayload, RpcRequestPayload } from './codec.js';
import {
  RpcError,
  RpcErrors,
  rpcErrorFromJsonRpc,
  toRpcError,
} from './errors.js';
import { RpcRouter } from './router.js';
import type {
  PendingServerCall,
  ServerCallOptions,
  StatefulTransport,
} from './transport.js';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export type WebTransportHandlerOptions<TState> = {
  codec?: RpcCodec;
  serverCallTimeoutMs?: number;
};

export class WebTransportHandler<TState> {
  private readonly router: RpcRouter<TState>;
  private readonly transport: StatefulTransport;
  private readonly state: TState;
  private readonly codec: RpcCodec;
  private readonly serverCallTimeoutMs: number;
  private nextId = 1;
  private readonly pending = new Map<RpcId, PendingServerCall>();

  constructor(
    router: RpcRouter<TState>,
    transport: StatefulTransport,
    state: TState,
    opts?: WebTransportHandlerOptions<TState>
  ) {
    this.router = router;
    this.transport = transport;
    this.state = state;
    this.codec = opts?.codec ?? router.codec;
    this.serverCallTimeoutMs = opts?.serverCallTimeoutMs ?? 5000;

    this.transport.onMessage((data) => this.handleMessage(data));
    this.transport.onClose(() =>
      this.rejectPending(
        new RpcError({
          error: RpcErrors.INTERNAL_ERROR,
          message: 'Transport closed',
        })
      )
    );
    this.transport.onError?.((err) => this.rejectPending(err));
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
    const encoded = codec.encodeRequest(payload);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC client call timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timeout });
      Promise.resolve(this.transport.send(encoded)).catch((err) => {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(err);
      });
    });
  }

  notifyClient(method: string, params: unknown, codec?: RpcCodec): void {
    const payload: RpcRequestPayload = { method, params };
    const encoded = (codec ?? this.codec).encodeRequest(payload);
    void this.transport.send(encoded);
  }

  private async handleMessage(data: unknown): Promise<void> {
    let payload: RpcPayload;
    try {
      payload = await this.decode(data);
    } catch (err) {
      this.transport.send(
        this.codec.encodeError(
          null,
          err instanceof RpcError
            ? err
            : new RpcError({
                error: RpcErrors.PARSE_ERROR,
                message: 'Parse error',
              })
        )
      );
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
      const { id, method, params } = payload;
      const isNotification = typeof id === 'undefined';
      try {
        const result = await this.router.call(method, this.state, params);
        if (!isNotification) {
          await this.transport.send(
            this.codec.encodeResponse(id ?? null, result)
          );
        }
      } catch (err) {
        if (!isNotification) {
          await this.transport.send(
            this.codec.encodeError(id ?? null, toRpcError(err))
          );
        }
      }
    }
  }

  private async decode(data: unknown): Promise<RpcPayload> {
    if (this.codec.decode) return await this.codec.decode(data);
    if (typeof data === 'string') return JSON.parse(data) as RpcPayload;
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data))
      return JSON.parse(data.toString('utf-8')) as RpcPayload;
    throw new RpcError({
      error: RpcErrors.PARSE_ERROR,
      message: 'Unsupported payload',
    });
  }

  private generateId(): number {
    return this.nextId++;
  }

  private rejectPending(err: unknown): void {
    for (const [id, pending] of this.pending.entries()) {
      if (pending.timeout) clearTimeout(pending.timeout);
      pending.reject(err);
      this.pending.delete(id);
    }
  }
}
