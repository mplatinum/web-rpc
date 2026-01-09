import { type z, type ZodType } from 'zod';
import { RpcCodec, RpcPayload, RpcRequestPayload } from '../codec.js';
import { RpcError, RpcErrors, rpcErrorFromJsonRpc } from '../errors.js';

type SchemaMap = Record<string, ZodType>;

export type HttpClientOptions<
  TSchemas extends SchemaMap | undefined = undefined
> = {
  endpoint: string;
  fetchImpl: typeof fetch;
  codec: RpcCodec;
  defaultTimeoutMs?: number;
  getAuthToken?: () => string | Promise<string>;
  schemas?: TSchemas;
};

export type HttpCallOptions<TSchema extends ZodType = ZodType> = {
  timeoutMs?: number;
  signal?: AbortSignal;
  schema?: TSchema;
};
type HttpCallOptionsWithSchema<TSchema extends ZodType> = HttpCallOptions<TSchema> & {
  schema: TSchema;
};
type HttpCallOptionsWithoutSchema = Omit<HttpCallOptions, 'schema'>;

export type HttpNotifyOptions = {
  codec?: RpcCodec;
};

export class RpcHttpClient<
  TSchemas extends SchemaMap | undefined = undefined
> {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly codec: RpcCodec;
  private readonly defaultTimeoutMs: number;
  private readonly getAuthToken?: () => string | Promise<string>;
  private readonly schemas?: TSchemas;

  constructor(options: HttpClientOptions<TSchemas>) {
    this.endpoint = options.endpoint;
    this.fetchImpl = options.fetchImpl;
    this.codec = options.codec;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 3000;
    this.getAuthToken = options.getAuthToken;
    this.schemas = options.schemas;
  }

  private getSchemaForMethod(method: string): ZodType | undefined {
    const schemas = this.schemas as SchemaMap | undefined;
    return schemas?.[method];
  }

  async call<TName extends keyof NonNullable<TSchemas> & string>(
    method: TName,
    params: unknown,
    opts?: Omit<HttpCallOptions<NonNullable<TSchemas>[TName]>, 'schema'>
  ): Promise<z.infer<NonNullable<TSchemas>[TName]>>;

  async call<TSchema extends ZodType>(
    method: string,
    params: unknown,
    opts: HttpCallOptionsWithSchema<TSchema>
  ): Promise<z.infer<TSchema>>;

  async call(
    method: string,
    params: unknown,
    opts?: HttpCallOptionsWithoutSchema
  ): Promise<unknown>;

  async call(
    method: string,
    params: unknown,
    opts: HttpCallOptionsWithoutSchema = {}
  ): Promise<unknown> {
    const options = opts as HttpCallOptions;
    const schema =
      options.schema ?? this.getSchemaForMethod(method);
    const id = Date.now();
    const payload: RpcRequestPayload = { id, method, params };
    const headers: Record<string, string> = {
      'content-type': this.codec.contentType,
    };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      options.timeoutMs ?? this.defaultTimeoutMs
    );
    if (options?.signal) {
      options.signal.addEventListener('abort', () => controller.abort(), {
        once: true,
      });
    }

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: (await this.codec.encodeRequest(payload)) as BodyInit,
        signal: controller.signal,
      });

      const raw = this.codec.contentType.includes('json')
        ? await response.text()
        : await response.arrayBuffer();
      const decoded: RpcPayload = this.codec.decode
        ? await this.codec.decode(raw)
        : (JSON.parse(raw as string) as RpcPayload);

      if ('error' in decoded) {
        throw rpcErrorFromJsonRpc(decoded.error);
      }

      if ('result' in decoded) {
        return this.validateWithSchema(schema, decoded.result);
      }

      throw new RpcError({
        error: RpcErrors.INVALID_REQUEST,
        message: 'Invalid RPC response',
      });
    } catch (err) {
      if (err instanceof RpcError) throw err;
      throw new RpcError({
        error: RpcErrors.INTERNAL_ERROR,
        message: (err as Error)?.message ?? 'HTTP transport error',
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  async notify(
    method: string,
    params: unknown,
    opts?: HttpNotifyOptions
  ): Promise<void> {
    const codec = opts?.codec ?? this.codec;
    const payload: RpcRequestPayload = { method, params };
    const headers: Record<string, string> = {
      'content-type': codec.contentType,
    };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.defaultTimeoutMs);

    try {
      await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: (await codec.encodeRequest(payload)) as BodyInit,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private validateWithSchema<TSchema extends ZodType | undefined>(
    schema: TSchema,
    value: unknown
  ): TSchema extends ZodType ? z.infer<TSchema> : unknown {
    if (!schema) return value as TSchema extends ZodType ? z.infer<TSchema> : unknown;
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new RpcError({
        error: RpcErrors.INVALID_PARAMS,
        message: parsed.error.message,
      });
    return parsed.data as TSchema extends ZodType ? z.infer<TSchema> : unknown;
  }
}
