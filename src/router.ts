import { RpcCodec } from './codec';
import { RpcError, RpcErrors } from './errors';

type Handler<TState> = (state: TState, params: unknown) => unknown | Promise<unknown>;
type Predicate<TState> = (state: TState) => boolean | Promise<boolean>;

type HandlerEntry<TState> = {
  handler: Handler<TState>;
  predicate?: Predicate<TState>;
};

export type RpcRouterOptions<TState> = {
  codec: RpcCodec;
  onError?: (err: unknown) => void;
};

export class RpcRouter<TState> {
  readonly codec: RpcCodec;
  private readonly handlers = new Map<string, HandlerEntry<TState>>();
  private readonly onError?: (err: unknown) => void;

  constructor(opts: RpcRouterOptions<TState>) {
    this.codec = opts.codec;
    this.onError = opts.onError;
  }

  on(name: string, handler: Handler<TState>): this {
    this.handlers.set(name, { handler });
    return this;
  }

  protected(predicate: Predicate<TState>): RpcRouterScope<TState> {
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
