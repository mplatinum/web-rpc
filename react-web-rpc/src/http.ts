import { useCallback, useEffect, useMemo, useRef } from "react";
import { JsonRpc, type RpcCodec } from "@mplatinum/web-rpc";
import {
  RpcHttpClient,
  type HttpCallOptions,
  type HttpNotifyOptions,
} from "@mplatinum/web-rpc/client/http";
import { type z, type ZodType } from "zod";

type SchemaMap = Record<string, ZodType>;

export type UseRpcHttpOptions<
  TSchemas extends SchemaMap | undefined = undefined
> = {
  endpoint: string;
  codec?: RpcCodec;
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
  getAuthToken?: () => string | Promise<string>;
  schemas?: TSchemas;
};

type HttpCallWithSchema<TSchema extends ZodType> = HttpCallOptions<TSchema> & {
  schema: TSchema;
};
type HttpCall<TSchemas extends SchemaMap | undefined> =
  TSchemas extends SchemaMap
    ? {
        <TName extends keyof TSchemas & string>(
          method: TName,
          params: unknown,
          opts?: Omit<HttpCallOptions<TSchemas[TName]>, "schema">
        ): Promise<z.infer<TSchemas[TName]>>;
        <TSchema extends ZodType>(
          method: string,
          params: unknown,
          opts: HttpCallWithSchema<TSchema>
        ): Promise<z.infer<TSchema>>;
        (
          method: string,
          params: unknown,
          opts?: HttpCallOptions
        ): Promise<unknown>;
      }
    : {
        <TSchema extends ZodType>(
          method: string,
          params: unknown,
          opts: HttpCallWithSchema<TSchema>
        ): Promise<z.infer<TSchema>>;
        (
          method: string,
          params: unknown,
          opts?: HttpCallOptions
        ): Promise<unknown>;
      };

export const useRpcHttp = <
  TSchemas extends SchemaMap | undefined = undefined
>(
  options: UseRpcHttpOptions<TSchemas>
) => {
  const { endpoint, defaultTimeoutMs, getAuthToken, schemas } = options;

  const codec = useMemo(() => options.codec ?? new JsonRpc(), [options.codec]);

  const fetchImpl = useMemo(
    () =>
      options.fetchImpl ??
      ((...args: Parameters<typeof fetch>) => fetch(...args)),
    [options.fetchImpl]
  );

  const client = useMemo(
    () =>
      new RpcHttpClient<TSchemas>({
        endpoint,
        codec,
        fetchImpl,
        defaultTimeoutMs,
        getAuthToken,
        schemas,
      }),
    [endpoint, codec, fetchImpl, defaultTimeoutMs, getAuthToken, schemas]
  );

  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const call = useCallback(
    (async (...args: any[]) => {
      const result = await client.call(...(args as Parameters<typeof client.call>));
      return result;
    }) as HttpCall<TSchemas>,
    [client]
  );

  const notify = useCallback(
    async (method: string, params: unknown, opts?: HttpNotifyOptions) => {
      await client.notify(method, params, opts);
    },
    []
  );

  return { client, call, notify };
};

export type UseRpcHttp<
  TSchemas extends SchemaMap | undefined = undefined
> = ReturnType<typeof useRpcHttp<TSchemas>>;
