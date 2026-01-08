/* eslint-disable @typescript-eslint/no-explicit-any */
import { type z, type ZodType } from 'zod';
import { RpcCodec } from './codec.js';
import { JsonRpc } from './codecs/index.js';
import { WsTransport } from './ws.js';
import { RpcError, RpcErrors, toRpcError } from './errors.js';

type Handler<TState, TParams> = (
  state: TState,
  params: TParams
) => unknown | Promise<unknown>;
type Predicate<TState> = (state: TState) => boolean | Promise<boolean>;
type RouteErrorHandler<TState, TParams> = (
  state: TState,
  params: TParams,
  err: unknown
) => unknown | Promise<unknown>;

type HandlerEntry<TState> = {
  handler: Handler<TState, any>;
  schema: ZodType;
  predicate?: Predicate<TState>;
  errorHandler?: RouteErrorHandler<TState, any>;
};

export interface RpcTransport<
  TState,
  TArgs extends unknown[] = unknown[],
  THandler = unknown
> {
  newHandler(router: RpcRouter<TState, any>, ...args: TArgs): THandler;
}

type TransportMap<TState> = Record<string, RpcTransport<TState, any[], any>>;
type InferState<TTransports> = TTransports extends TransportMap<infer S>
  ? S
  : unknown;

type TransportNewHandlerArgs<TState, TTransport> = TTransport extends {
  newHandler(router: RpcRouter<TState, any>, ...args: infer Rest): any;
}
  ? Rest
  : unknown[];

type TransportHandler<TTransport> = TTransport extends {
  newHandler(router: RpcRouter<any, any>, ...args: any): infer Handler;
}
  ? Handler
  : unknown;

export type RpcRouterOptions<
  TState,
  TTransports extends TransportMap<TState> = TransportMap<TState>
> = {
  codec?: RpcCodec;
  transport?: TTransports;
};

export class RpcRouter<
  TState,
  TTransports extends TransportMap<TState> = TransportMap<TState>
> {
  readonly codec: RpcCodec;
  readonly transports: TTransports;
  private readonly defaultTransportKey: keyof TTransports & string;
  private readonly handlers = new Map<string, HandlerEntry<TState>>();

  constructor(opts: RpcRouterOptions<TState, TTransports> = {}) {
    this.codec = opts.codec ?? new JsonRpc();

    const normalized = this.normalizeTransports(
      opts.transport as TTransports | undefined
    );
    this.transports = normalized.transports;
    this.defaultTransportKey = normalized.defaultKey;
  }

  private addHandler<TSchema extends ZodType>(
    name: string,
    schema: TSchema,
    handler: Handler<TState, z.infer<TSchema>>,
    predicate?: Predicate<TState>
  ): HandlerEntry<TState> {
    const entry: HandlerEntry<TState> = { handler, schema, predicate };
    this.handlers.set(name, entry);
    return entry;
  }

  on<TSchema extends ZodType>(
    name: string,
    schema: TSchema,
    handler: Handler<TState, z.infer<TSchema>>
  ): RouteBuilder<TState, z.infer<TSchema>, TTransports> {
    return new RouteBuilder(this, this.addHandler(name, schema, handler));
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
      throw new RpcError({
        error: RpcErrors.METHOD_NOT_FOUND,
        message: `Method not found: ${name}`,
      });
    }

    const parsed = entry.schema.safeParse(params);
    if (!parsed.success) {
      throw await this.handleRouteError(
        entry,
        state,
        params,
        new RpcError({
          error: RpcErrors.INVALID_PARAMS,
          message: parsed.error.message,
        })
      );
    }

    const parsedParams = parsed.data;
    try {
      if (entry.predicate) {
        const allowed = await entry.predicate(state);
        if (!allowed) {
          throw new RpcError({
            error: RpcErrors.UNAUTHORIZED,
            message: 'Unauthorized',
          });
        }
      }

      const result = await entry.handler(state, parsedParams);
      if (result instanceof RpcError) {
        throw result;
      }
      return result;
    } catch (err) {
      throw await this.handleRouteError(entry, state, parsedParams, err);
    }
  }

  _registerProtected<TSchema extends ZodType>(
    name: string,
    schema: TSchema,
    handler: Handler<TState, z.infer<TSchema>>,
    predicate: Predicate<TState>
  ): RouteBuilder<TState, z.infer<TSchema>, TTransports> {
    return new RouteBuilder(
      this,
      this.addHandler(name, schema, handler, predicate)
    );
  }

  private async handleRouteError<TParams>(
    entry: HandlerEntry<TState>,
    state: TState,
    params: TParams,
    err: unknown
  ): Promise<RpcError> {
    const handled = await this.runRouteErrorHandler(entry, state, params, err);
    const finalError = handled ?? err;

    return finalError instanceof RpcError ? finalError : toRpcError(finalError);
  }

  private async runRouteErrorHandler<TParams>(
    entry: HandlerEntry<TState>,
    state: TState,
    params: TParams,
    err: unknown
  ): Promise<unknown> {
    if (!entry.errorHandler) return err;
    try {
      return await entry.errorHandler(state, params, err);
    } catch (handlerErr) {
      return handlerErr;
    }
  }

  newHandler<K extends keyof TTransports & string>(
    name: K,
    ...args: TransportNewHandlerArgs<TState, TTransports[K]>
  ): TransportHandler<TTransports[K]> {
    const transport = this.transports[name];
    if (!transport) {
      throw new RpcError({
        error: RpcErrors.INVALID_REQUEST,
        message: `Unknown transport: ${name}`,
      });
    }
    return transport.newHandler(
      this,
      ...(args as TransportNewHandlerArgs<TState, RpcTransport<TState>>)
    ) as TransportHandler<TTransports[K]>;
  }

  private normalizeTransports(transport: TTransports | undefined): {
    transports: TTransports;
    defaultKey: keyof TTransports & string;
  } {
    if (
      transport &&
      typeof transport === 'object' &&
      Object.keys(transport).length
    ) {
      const key = Object.keys(transport)[0] as keyof TTransports & string;
      return { transports: transport, defaultKey: key };
    }

    const normalized = {
      ws: new WsTransport<TState>() as RpcTransport<TState, any[], any>,
    } as unknown as TTransports;
    return {
      transports: normalized,
      defaultKey: 'ws' as keyof TTransports & string,
    };
  }
}

export class RouteBuilder<
  TState,
  TParams,
  TTransports extends TransportMap<TState>
> {
  private readonly router: RpcRouter<TState, TTransports>;
  private readonly entry: HandlerEntry<TState>;

  constructor(
    router: RpcRouter<TState, TTransports>,
    entry: HandlerEntry<TState>
  ) {
    this.router = router;
    this.entry = entry;
  }

  error(
    handler: RouteErrorHandler<TState, TParams>
  ): RpcRouter<TState, TTransports> {
    this.entry.errorHandler = handler as RouteErrorHandler<TState, any>;
    return this.router;
  }
}

export class RpcRouterScope<TState> {
  private readonly router: RpcRouter<TState, any>;
  private readonly predicate: Predicate<TState>;

  constructor(router: RpcRouter<TState, any>, predicate: Predicate<TState>) {
    this.router = router;
    this.predicate = predicate;
  }

  on<TSchema extends ZodType>(
    name: string,
    schema: TSchema,
    handler: Handler<TState, z.infer<TSchema>>
  ): RouteBuilder<TState, z.infer<TSchema>, any> {
    return this.router._registerProtected(
      name,
      schema,
      handler,
      this.predicate
    );
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState> {
    const combined: Predicate<TState> = async (state) =>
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
  opts: RpcRouterOptions<TState, TTransports> = {} as RpcRouterOptions<
    TState,
    TTransports
  >
): RpcRouter<TState, TTransports> {
  return new RpcRouter<TState, TTransports>(opts);
}
