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
  newHandler(router: RpcRouter<TState>, socket: TSocket, state: TState): THandler;
}

type TransportMap<TState> = Record<string, RpcTransport<TState, any, any>>;

export type RpcRouterOptions<TState> = {
  codec?: RpcCodec;
  transport?: RpcTransport<TState, unknown, unknown> | TransportMap<TState>;
  onError?: (err: unknown) => void;
};

export class RpcRouter<TState> {
  readonly codec: RpcCodec;
  readonly transports: TransportMap<TState>;
  private readonly defaultTransportKey: string;
  private readonly handlers = new Map<string, HandlerEntry<TState>>();
  private readonly onError?: (err: unknown) => void;

  constructor(opts: RpcRouterOptions<TState> = {}) {
    this.codec = opts.codec ?? new JsonRpc();

    if (opts.transport && 'newHandler' in opts.transport) {
      this.transports = { default: opts.transport as RpcTransport<TState, any, any> };
      this.defaultTransportKey = 'default';
    } else if (opts.transport && Object.keys(opts.transport).length) {
      this.transports = opts.transport as TransportMap<TState>;
      this.defaultTransportKey = Object.keys(this.transports)[0];
    } else {
      this.transports = { default: new WsTransport() as RpcTransport<TState, any, any> };
      this.defaultTransportKey = 'default';
    }

    this.onError = opts.onError;
  }

  on(name: string, handler: Handler<TState>): this {
    this.handlers.set(name, { handler });
    return this;
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState> {
    return new RpcRouterScope(this, predicate);
  }

  get transport(): RpcTransport<TState, any, any> {
    return this.transports[this.defaultTransportKey];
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

  newHandler(name: string, socket: unknown, state?: TState): unknown;
  newHandler(socket: unknown, state: TState): unknown;
  newHandler(arg1: unknown, arg2: unknown, arg3?: unknown): unknown {
    if (typeof arg1 === 'string') {
      const transport = this.transports[arg1];
      if (!transport) {
        throw new RpcError({ error: RpcErrors.INVALID_REQUEST, message: `Unknown transport: ${arg1}` });
      }
      return transport.newHandler(this, arg2, arg3 as TState);
    }

    const transport = this.transports[this.defaultTransportKey];
    return transport.newHandler(this, arg1, arg2 as TState);
  }
}

export class RpcRouterScope<TState> {
  private readonly router: RpcRouter<TState>;
  private readonly predicate: Predicate<TState>;

  constructor(router: RpcRouter<TState>, predicate: Predicate<TState>) {
    this.router = router;
    this.predicate = predicate;
  }

  on(name: string, handler: Handler<TState>): this {
    this.router._registerProtected(name, handler, this.predicate);
    return this;
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState> {
    const combined: Predicate<TState> = async state =>
      (await this.predicate(state)) && (await predicate(state));
    return new RpcRouterScope(this.router, combined);
  }

  call(name: string, state: TState, params: unknown): Promise<unknown> {
    return this.router.call(name, state, params);
  }
}
