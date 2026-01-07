import { type z, type ZodType } from "zod";
import { RpcCodec, RpcPayload, RpcRequestPayload } from "../codec.js";
import { RpcError, RpcErrors, rpcErrorFromJsonRpc } from "../errors.js";

export type HttpClientOptions = {
  endpoint: string;
  fetchImpl: typeof fetch;
  codec: RpcCodec;
  defaultTimeoutMs?: number;
  getAuthToken?: () => string | Promise<string>;
};

export type HttpCallOptions<TSchema extends ZodType = ZodType> = {
  timeoutMs?: number;
  signal?: AbortSignal;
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

  async call<TSchema extends ZodType>(
    method: string,
    params: unknown,
    opts: HttpCallOptions<TSchema> & { schema: TSchema }
  ): Promise<z.infer<TSchema>>;

  async call(
    method: string,
    params: unknown,
    opts?: HttpCallOptions
  ): Promise<unknown>;

  async call<TSchema extends ZodType>(
    method: string,
    params: unknown,
    opts: HttpCallOptions<TSchema> & { schema: TSchema }
  ): Promise<z.infer<TSchema>> {
    const id = Date.now();
    const payload: RpcRequestPayload = { id, method, params };
    const headers: Record<string, string> = {
      "content-type": this.codec.contentType,
    };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      opts?.timeoutMs ?? this.defaultTimeoutMs
    );
    if (opts?.signal) {
      opts.signal.addEventListener("abort", () => controller.abort(), {
        once: true,
      });
    }

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers,
        body: (await this.codec.encodeRequest(payload)) as BodyInit,
        signal: controller.signal,
      });

      const raw = this.codec.contentType.includes("json")
        ? await response.text()
        : await response.arrayBuffer();
      const decoded: RpcPayload = this.codec.decode
        ? await this.codec.decode(raw)
        : (JSON.parse(raw as string) as RpcPayload);

      if ("error" in decoded) {
        throw rpcErrorFromJsonRpc(decoded.error);
      }

      if ("result" in decoded) {
        return this.validateWithSchema(opts?.schema, decoded.result);
      }

      throw new RpcError({
        error: RpcErrors.INVALID_REQUEST,
        message: "Invalid RPC response",
      });
    } catch (err) {
      if (err instanceof RpcError) throw err;
      throw new RpcError({
        error: RpcErrors.INTERNAL_ERROR,
        message: (err as Error)?.message ?? "HTTP transport error",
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
      "content-type": codec.contentType,
    };

    if (this.getAuthToken) {
      const token = await this.getAuthToken();
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.defaultTimeoutMs);

    try {
      await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers,
        body: (await codec.encodeRequest(payload)) as BodyInit,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private validateWithSchema<TSchema extends ZodType>(
    schema: TSchema,
    value: unknown
  ): z.infer<TSchema>;

  private validateWithSchema(schema: undefined, value: unknown): unknown;

  private validateWithSchema(schema: ZodType | undefined, value: unknown) {
    if (!schema) return value;
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new RpcError({
        error: RpcErrors.INVALID_PARAMS,
        message: parsed.error.message,
      });
    return parsed.data;
  }
}
