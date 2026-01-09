/* eslint-disable @typescript-eslint/no-explicit-any */
import { type z, type ZodType } from 'zod';
import { RpcId, RpcPayload, RpcRequestPayload } from '../codec.js';
import { RpcError, RpcErrors, rpcErrorFromJsonRpc } from '../errors.js';
import { BrowserCodec, JsonRpc } from './codecs.js';

type Pending = {
  resolve: (value: any) => void;
  reject: (err: unknown) => void;
  timeout?: ReturnType<typeof setTimeout>;
  schema?: ZodType;
};

type SchemaMap = Record<string, ZodType>;

type WebSocketLike = {
  readyState: number;
  protocol?: string;
  binaryType?: string;
  send(data: unknown): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    event: 'open' | 'close' | 'error' | 'message',
    listener: (...args: any[]) => void
  ): void;
  on?(
    event: 'open' | 'close' | 'error' | 'message',
    listener: (...args: any[]) => void
  ): void;
  removeEventListener?: (
    event: 'open' | 'close' | 'error' | 'message',
    listener: (...args: any[]) => void
  ) => void;
};

export type RpcClientOptions<
  TSchemas extends SchemaMap | undefined = undefined
> = {
  codec?: BrowserCodec;
  defaultTimeoutMs?: number;
  schemas?: TSchemas;
};

export type CallOptions<TSchema extends ZodType = ZodType> = {
  timeoutMs?: number;
  schema?: TSchema;
};
type CallOptionsWithSchema<TSchema extends ZodType> = CallOptions<TSchema> & {
  schema: TSchema;
};
type CallOptionsWithoutSchema = Omit<CallOptions, 'schema'>;

export type NotificationHandlerMap<TSchemas extends Record<string, ZodType>> = {
  [K in keyof TSchemas]?: (
    params: z.infer<TSchemas[K]>,
    method: K
  ) => void | Promise<void>;
};

export type NotificationConfig<TSchemas extends Record<string, ZodType>> = {
  handlers: NotificationHandlerMap<TSchemas>;
  schemas: TSchemas;
  fallback?: (payload: RpcPayload) => void | Promise<void>;
};

export class RpcWebsocketClient<
  TSchemas extends SchemaMap | undefined = undefined
> {
  private readonly socket: WebSocketLike;
  private readonly codec: BrowserCodec;
  private readonly defaultTimeoutMs: number;
  private readonly schemas?: TSchemas;
  private readonly pending = new Map<RpcId, Pending>();
  private nextId = 1;
  private bound = false;

  private notificationHandlers?: Map<
    string,
    {
      schema: ZodType;
      handler: (params: unknown, method: string) => void | Promise<void>;
    }
  >;
  private notificationFallback?: (payload: RpcPayload) => void | Promise<void>;

  public onStateChange?: (state: 'open' | 'closed' | 'error') => void;
  public onError?: (err: Error) => void;

  constructor(
    socket: WebSocketLike,
    options: RpcClientOptions<TSchemas> = {}
  ) {
    this.socket = socket;
    this.codec = options.codec ?? new JsonRpc();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 4000;
    this.schemas = options.schemas;

    if ('binaryType' in socket) {
      this.socket.binaryType = 'arraybuffer';
    }
    this.bindSocket();
  }

  /* Used for tests */
  connect(): Promise<void> {
    if (this.socket.readyState === 1) {
      this.setState('open');
      return Promise.resolve();
    }

    if (this.socket.readyState === 2 || this.socket.readyState === 3) {
      return Promise.reject(new Error('WebSocket is closed'));
    }

    return new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        this.setState('open');
        resolve();
      };

      const onError = (err: unknown) => {
        cleanup();
        this.setState('error');
        reject(err);
      };

      const onClose = () => {
        cleanup();
        this.setState('closed');
        reject(new Error('WebSocket closed before opening'));
      };

      const cleanup = () => {
        this.socket.removeEventListener?.('open', onOpen);
        this.socket.removeEventListener?.('error', onError);
        this.socket.removeEventListener?.('close', onClose);
      };

      this.socket.addEventListener('open', onOpen);
      this.socket.addEventListener('error', onError);
      this.socket.addEventListener('close', onClose);
    });
  }

  close(): void {
    this.socket.close();
  }

  private getSchemaForMethod(method: string): ZodType | undefined {
    const schemas = this.schemas as SchemaMap | undefined;
    return schemas?.[method];
  }

  async call<TName extends keyof NonNullable<TSchemas> & string>(
    method: TName,
    params: unknown,
    opts?: Omit<CallOptions<NonNullable<TSchemas>[TName]>, 'schema'>
  ): Promise<z.infer<NonNullable<TSchemas>[TName]>>;

  async call<TSchema extends ZodType>(
    method: string,
    params: unknown,
    opts: CallOptionsWithSchema<TSchema>
  ): Promise<z.infer<TSchema>>;
  async call(
    method: string,
    params: unknown,
    opts?: CallOptionsWithoutSchema
  ): Promise<unknown>;
  async call(
    method: string,
    params: unknown,
    opts: CallOptionsWithoutSchema = {}
  ): Promise<unknown> {
    if (!this.isOpen()) {
      return Promise.reject(new Error('WebSocket is not connected'));
    }

    const options = opts as CallOptions;
    const resolvedSchema =
      options.schema ?? this.getSchemaForMethod(method);
    const id = this.nextId++;
    const payload: RpcRequestPayload = { id, method, params };
    try {
      await this.send(payload);
    } catch (err) {
      return Promise.reject(err);
    }

    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `Timeout after ${options.timeoutMs ?? this.defaultTimeoutMs}ms`
          )
        );
      }, options.timeoutMs ?? this.defaultTimeoutMs);

      this.pending.set(id, {
        resolve,
        reject,
        timeout,
        schema: resolvedSchema as ZodType | undefined,
      });
    });
  }

  notify(method: string, params: unknown): Promise<void> {
    if (!this.isOpen()) throw new Error('WebSocket is not connected');
    return this.send({ method, params });
  }

  onNotification(callback: (payload: RpcPayload) => void | Promise<void>): void;
  onNotification<TSchemas extends Record<string, ZodType>>(
    config: NotificationConfig<TSchemas>
  ): void;
  onNotification<TSchemas extends Record<string, ZodType>>(
    configOrCallback:
      | NotificationConfig<TSchemas>
      | ((payload: RpcPayload) => void | Promise<void>)
  ): void {
    // Simple callback mode (backward compatible)
    if (typeof configOrCallback === 'function') {
      this.notificationFallback = configOrCallback;
      this.notificationHandlers = undefined;
      return;
    }

    // Typed handlers mode
    const { handlers, schemas, fallback } = configOrCallback;

    // Build handler map with schema validation
    this.notificationHandlers = new Map();
    for (const [method, handler] of Object.entries(handlers)) {
      const schema = schemas[method];
      if (!schema) {
        throw new Error(`No schema found for notification method: ${method}`);
      }
      if (handler) {
        this.notificationHandlers.set(method, { schema, handler });
      }
    }

    this.notificationFallback = fallback;
  }

  private bindSocket(): void {
    if (this.bound) return;
    this.bound = true;

    const onMessage = (evt: any) => {
      void this.handleMessage(evt?.data ?? evt);
    };

    const onClose = () => {
      this.setState('closed');
      this.rejectPending(new Error('Socket closed'));
    };

    const onError = (err: Error) => {
      this.setState('error');
      this.onError?.(err);
    };

    if (typeof this.socket.addEventListener === 'function') {
      this.socket.addEventListener('message', onMessage);
      this.socket.addEventListener('close', onClose);
      this.socket.addEventListener('error', onError);
      return;
    }

    if (typeof this.socket.on === 'function') {
      this.socket.on('message', onMessage);
      this.socket.on('close', onClose);
      this.socket.on('error', onError);
      return;
    }

    throw new Error('Socket does not support event subscription');
  }

  private async send(payload: RpcRequestPayload): Promise<void> {
    if (!this.isOpen()) {
      throw new Error('WebSocket is not connected');
    }
    const encoded = await this.codec.encodeRequest(payload);
    this.socket.send(encoded);
  }

  private async handleMessage(raw: unknown): Promise<void> {
    let payload: RpcPayload;
    try {
      const withData =
        raw && typeof raw === 'object' && 'data' in (raw as any)
          ? (raw as any).data
          : raw;
      const normalized =
        typeof Blob !== 'undefined' && withData instanceof Blob
          ? await withData.arrayBuffer()
          : (withData as unknown);

      payload = await this.codec.decode(normalized);
    } catch (err) {
      this.onError?.(err as Error);
      return;
    }

    if (payload && typeof payload === 'object') {
      if ('result' in payload || 'error' in payload) {
        const pending = this.pending.get(payload.id);
        if (!pending) {
          if ('error' in payload) {
            this.onError?.(rpcErrorFromJsonRpc(payload.error));
          }
          return;
        }

        if ('result' in payload) {
          try {
            const validated = this.validateWithSchema(
              pending.schema,
              payload.result
            );
            pending.resolve(validated);
          } catch (err) {
            pending.reject(err);
          }
        } else {
          pending.reject(rpcErrorFromJsonRpc(payload.error));
        }

        if (pending.timeout) clearTimeout(pending.timeout);
        this.pending.delete(payload.id);
        return;
      }

      if ('code' in payload && 'message' in payload) {
        this.onError?.(rpcErrorFromJsonRpc(payload as any));
        return;
      }

      if ('method' in payload) {
        const notificationPayload = payload as RpcRequestPayload;
        const method = notificationPayload.method;

        // Try typed handlers first
        if (this.notificationHandlers?.has(method)) {
          const entry = this.notificationHandlers.get(method)!;
          try {
            const validatedParams = this.validateWithSchema(
              entry.schema,
              notificationPayload.params
            );
            void entry.handler(validatedParams, method);
          } catch (err) {
            this.onError?.(err as Error);
          }
          return;
        }

        // Fall back to untyped handler
        if (this.notificationFallback) {
          this.notificationFallback(payload);
        }
      }
    }
  }

  private rejectPending(err: unknown): void {
    for (const [id, pending] of this.pending.entries()) {
      if (pending.timeout) clearTimeout(pending.timeout);
      pending.reject(err);
      this.pending.delete(id);
    }
  }

  private setState(state: 'open' | 'closed' | 'error'): void {
    this.onStateChange?.(state);
  }

  private validateWithSchema<TSchema extends ZodType | undefined>(
    schema: TSchema,
    value: unknown
  ): TSchema extends ZodType ? z.infer<TSchema> : unknown {
    if (!schema)
      return value as TSchema extends ZodType ? z.infer<TSchema> : unknown;
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new RpcError({
        error: RpcErrors.INVALID_PARAMS,
        message: parsed.error.message,
      });
    }
    return parsed.data as TSchema extends ZodType ? z.infer<TSchema> : unknown;
  }

  private isOpen(): boolean {
    return this.socket.readyState === 1;
  }
}
