import { type z, type ZodTypeAny } from 'zod';
import { RpcCodec } from './codec';
import { JsonRpc } from './codecs';
import { WsTransport } from './ws';
import { RpcError, RpcErrors } from './errors';

type Handler<TState, TParams> = (state: TState, params: TParams) => unknown | Promise<unknown>;
type Predicate<TState> = (state: TState) => boolean | Promise<boolean>;

type HandlerEntry<TState> = {
  handler: Handler<TState, any>;
  schema: ZodTypeAny;
  predicate?: Predicate<TState>;
};

export interface RpcTransport<TState, TSocket = unknown, THandler = unknown> {
  newHandler(router: RpcRouter<TState, any>, socket: TSocket, state: TState): THandler;
}

type TransportMap<TState> = Record<string, RpcTransport<TState, any, any>>;
type DefaultTransports<TState> = { ws: WsTransport<TState> };
type InferState<TTransports> = TTransports extends TransportMap<infer S> ? S : unknown;

type TransportNewHandlerArgs<TState, TTransport> = TTransport extends {
  newHandler(router: RpcRouter<TState, any>, ...args: infer Rest): any;
}
  ? Rest
  : [unknown, TState];

type TransportHandler<TTransport> = TTransport extends {
  newHandler(router: RpcRouter<any, any>, ...args: any): infer Handler;
}
  ? Handler
  : unknown;

export type RpcRouterOptions<TState, TTransports extends TransportMap<TState> = TransportMap<TState>> = {
  codec?: RpcCodec;
  transport?: TTransports;
  onError?: (err: unknown) => void;
};

export class RpcRouter<
  TState,
  TTransports extends TransportMap<TState> = TransportMap<TState>
> {
  readonly codec: RpcCodec;
  readonly transports: TTransports;
  private readonly defaultTransportKey: keyof TTransports & string;
  private readonly handlers = new Map<string, HandlerEntry<TState>>();
  private readonly onError?: (err: unknown) => void;

  constructor(opts: RpcRouterOptions<TState, TTransports> = {}) {
    this.codec = opts.codec ?? new JsonRpc();

    const normalized = this.normalizeTransports(opts.transport as TTransports | undefined);
    this.transports = normalized.transports;
    this.defaultTransportKey = normalized.defaultKey;

    this.onError = opts.onError;
  }

  on<TSchema extends ZodTypeAny>(name: string, schema: TSchema, handler: Handler<TState, z.infer<TSchema>>): this {
    this.handlers.set(name, { handler, schema });
    return this;
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState> {
    return new RpcRouterScope(this, predicate);
  }

  get transport(): TTransports[keyof TTransports & string] {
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

      const parsed = entry.schema.safeParse(params);
      if (!parsed.success) {
        throw new RpcError({ error: RpcErrors.INVALID_PARAMS, message: parsed.error.message });
      }

      const result = await entry.handler(state, parsed.data);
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

  _registerProtected<TSchema extends ZodTypeAny>(
    name: string,
    schema: TSchema,
    handler: Handler<TState, z.infer<TSchema>>,
    predicate: Predicate<TState>
  ): void {
    this.handlers.set(name, { handler, schema, predicate });
  }

  newHandler<K extends keyof TTransports & string>(
    name: K,
    ...args: TransportNewHandlerArgs<TState, TTransports[K]>
  ): TransportHandler<TTransports[K]> {
    const transport = this.transports[name];
    if (!transport) {
      throw new RpcError({ error: RpcErrors.INVALID_REQUEST, message: `Unknown transport: ${name}` });
    }
    return transport.newHandler(this, ...(args as TransportNewHandlerArgs<TState, RpcTransport<TState>>)) as TransportHandler<
      TTransports[K]
    >;
  }

  private normalizeTransports(
    transport: TTransports | undefined
  ): { transports: TTransports; defaultKey: keyof TTransports & string } {
    if (transport && typeof transport === 'object' && Object.keys(transport).length) {
      const key = Object.keys(transport)[0] as keyof TTransports & string;
      return { transports: transport, defaultKey: key };
    }

    const normalized = { ws: new WsTransport<TState>() as RpcTransport<TState, any, any> } as unknown as TTransports;
    return { transports: normalized, defaultKey: 'ws' as keyof TTransports & string };
  }
}

export class RpcRouterScope<TState> {
  private readonly router: RpcRouter<TState, any>;
  private readonly predicate: Predicate<TState>;

  constructor(router: RpcRouter<TState, any>, predicate: Predicate<TState>) {
    this.router = router;
    this.predicate = predicate;
  }

  on<TSchema extends ZodTypeAny>(name: string, schema: TSchema, handler: Handler<TState, z.infer<TSchema>>): this {
    this.router._registerProtected(name, schema, handler, this.predicate);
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

export function createRouter<TTransports extends TransportMap<any>>(
  opts: RpcRouterOptions<InferState<TTransports>, TTransports>
): RpcRouter<InferState<TTransports>, TTransports>;
export function createRouter<TState = unknown>(
  opts?: RpcRouterOptions<TState, TransportMap<TState>>
): RpcRouter<TState, TransportMap<TState>>;
export function createRouter<TState, TTransports extends TransportMap<TState>>(
  opts: RpcRouterOptions<TState, TTransports> = {} as RpcRouterOptions<TState, TTransports>
): RpcRouter<TState, TTransports> {
  return new RpcRouter<TState, TTransports>(opts);
}
