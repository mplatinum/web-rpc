import { type z, type ZodTypeAny } from 'zod';
import { RpcCodec, RpcPayload, RpcRequestPayload } from '../codec';
import { RpcError, RpcErrors, rpcErrorFromJsonRpc } from '../errors';

export type HttpClientOptions = {
  endpoint: string;
  fetchImpl: typeof fetch;
  codec: RpcCodec;
  defaultTimeoutMs?: number;
  getAuthToken?: () => string | Promise<string>;
};

export type HttpCallOptions<TSchema extends ZodTypeAny = ZodTypeAny> = {
  timeoutMs?: number;
  signal?: AbortSignal;
  codec?: RpcCodec;
  schema?: TSchema;
};

export type HttpNotifyOptions = {
  codec?: RpcCodec;
};

export class RpcHttpClient {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly codec: RpcCodec;
  private readonly defaultTimeoutMs: number;
  private readonly getAuthToken?: () => string | Promise<string>;

  constructor(options: HttpClientOptions) {
    this.endpoint = options.endpoint;
    this.fetchImpl = options.fetchImpl;
    this.codec = options.codec;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 3000;
    this.getAuthToken = options.getAuthToken;
  }

  async call<TSchema extends ZodTypeAny>(
    method: string,
    params: unknown,
    opts: HttpCallOptions<TSchema> = {} as HttpCallOptions<TSchema>
  ): Promise<TSchema extends ZodTypeAny ? z.infer<TSchema> : unknown> {
    const codec = opts?.codec ?? this.codec;
    const id = Date.now();
    const payload: RpcRequestPayload = { id, method, params };
    const headers: Record<string, string> = { 'content-type': codec.contentType };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts?.timeoutMs ?? this.defaultTimeoutMs);
    if (opts?.signal) {
      opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: codec.encodeRequest(payload) as BodyInit,
        signal: controller.signal
      });

      const raw = codec.contentType.includes('json') ? await response.text() : await response.arrayBuffer();
      const decoded: RpcPayload = codec.decode ? codec.decode(raw) : (JSON.parse(raw as string) as RpcPayload);

      if ('error' in decoded) {
        throw rpcErrorFromJsonRpc(decoded.error);
      }

      if ('result' in decoded) {
        return this.validateWithSchema(
          opts.schema as ZodTypeAny | undefined,
          decoded.result
        ) as TSchema extends ZodTypeAny ? z.infer<TSchema> : unknown;
      }

      throw new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Invalid RPC response' });
    } catch (err) {
      if (err instanceof RpcError) throw err;
      throw new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: (err as Error)?.message ?? 'HTTP transport error' });
    } finally {
      clearTimeout(timeout);
    }
  }

  async notify(method: string, params: unknown, opts?: HttpNotifyOptions): Promise<void> {
    const codec = opts?.codec ?? this.codec;
    const payload: RpcRequestPayload = { method, params };
    const headers: Record<string, string> = { 'content-type': codec.contentType };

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
        body: codec.encodeRequest(payload) as BodyInit,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private validateWithSchema<T>(schema: ZodTypeAny | undefined, value: T): T {
    if (!schema) return value;
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new RpcError({ error: RpcErrors.INVALID_PARAMS, message: parsed.error.message });
    }
    return parsed.data as T;
  }
}
