import { RpcCodec } from './codec';
import { JsonRpc } from './codecs';
import { WsTransport } from './ws';
import { RpcError, RpcErrors } from './errors';

type Handler<TState> = (state: TState, params: unknown) => unknown | Promise<unknown>;
type Predicate<TState> = (state: TState) => boolean | Promise<boolean>;

type HandlerEntry<TState> = {
  handler: Handler<TState>;
  predicate?: Predicate<TState>;
};

export interface RpcTransport<TState, TSocket = unknown, THandler = unknown> {
  newHandler(router: RpcRouter<TState, any>, socket: TSocket, state: TState): THandler;
}

export type RpcRouterOptions<TState, TTransport extends RpcTransport<TState, unknown, unknown> = WsTransport<TState>> = {
  codec?: RpcCodec;
  transport?: TTransport;
  onError?: (err: unknown) => void;
};

type TransportSocket<TTransport> = TTransport extends RpcTransport<any, infer TSocket, any> ? TSocket : never;
type TransportHandler<TTransport> = TTransport extends RpcTransport<any, any, infer THandler> ? THandler : never;

export class RpcRouter<TState, TTransport extends RpcTransport<TState, unknown, unknown> = WsTransport<TState>> {
  readonly codec: RpcCodec;
  readonly transport: TTransport;
  private readonly handlers = new Map<string, HandlerEntry<TState>>();
  private readonly onError?: (err: unknown) => void;

  constructor(opts: RpcRouterOptions<TState, TTransport> = {}) {
    this.codec = opts.codec ?? new JsonRpc();
    this.transport = (opts.transport ?? new WsTransport()) as TTransport;
    this.onError = opts.onError;
  }

  on(name: string, handler: Handler<TState>): this {
    this.handlers.set(name, { handler });
    return this;
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState, TTransport> {
    return new RpcRouterScope(this, predicate);
  }

  async call(name: string, state: TState, params: unknown): Promise<unknown> {
    const entry = this.handlers.get(name);
    if (!entry) {
      throw new RpcError({ error: RpcErrors.METHOD_NOT_FOUND, message: `Method not found: ${name}` });
    }

    try {
      if (entry.predicate) {
        const allowed = await entry.predicate(state);
        if (!allowed) {
          throw new RpcError({ error: RpcErrors.UNAUTHORIZED, message: 'Unauthorized' });
        }
      }

      const result = await entry.handler(state, params);
      if (result instanceof RpcError) {
        throw result;
      }
      return result;
    } catch (err) {
      if (err instanceof RpcError) throw err;
      if (this.onError) this.onError(err);
      throw new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Internal error' });
    }
  }

  _registerProtected(name: string, handler: Handler<TState>, predicate: Predicate<TState>): void {
    this.handlers.set(name, { handler, predicate });
  }

  newHandler(socket: TransportSocket<TTransport>, state: TState): TransportHandler<TTransport> {
    return this.transport.newHandler(this, socket, state) as TransportHandler<TTransport>;
  }
}

export class RpcRouterScope<TState, TTransport extends RpcTransport<TState, unknown, unknown> = WsTransport<TState>> {
  private readonly router: RpcRouter<TState, TTransport>;
  private readonly predicate: Predicate<TState>;

  constructor(router: RpcRouter<TState, TTransport>, predicate: Predicate<TState>) {
    this.router = router;
    this.predicate = predicate;
  }

  on(name: string, handler: Handler<TState>): this {
    this.router._registerProtected(name, handler, this.predicate);
    return this;
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState, TTransport> {
    const combined: Predicate<TState> = async state =>
      (await this.predicate(state)) && (await predicate(state));
    return new RpcRouterScope(this.router, combined);
  }

  call(name: string, state: TState, params: unknown): Promise<unknown> {
    return this.router.call(name, state, params);
  }
}
