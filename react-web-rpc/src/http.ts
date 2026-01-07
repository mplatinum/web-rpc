import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { JsonRpc, type RpcCodec } from '@mplatinum/web-rpc';
import { RpcHttpClient, type HttpCallOptions, type HttpNotifyOptions } from '@mplatinum/web-rpc/client/http';
import { type z, type ZodType } from 'zod';

export type UseRpcHttpOptions = {
  endpoint: string;
  codec?: RpcCodec;
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
  getAuthToken?: () => string | Promise<string>;
};

type HttpCallWithSchema<TSchema extends ZodType> = HttpCallOptions<TSchema> & { schema: TSchema };
type HttpCall = {
  <TSchema extends ZodType>(method: string, params: unknown, opts: HttpCallWithSchema<TSchema>): Promise<z.infer<TSchema>>;
  (method: string, params: unknown, opts?: HttpCallOptions): Promise<unknown>;
};

export const useRpcHttp = (options: UseRpcHttpOptions) => {
  const { endpoint, defaultTimeoutMs, getAuthToken } = options;

  const codec = useMemo(() => 
    options.codec ?? new JsonRpc(),
    [options.codec]
  );

  const fetchImpl = useMemo(() => 
    options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args)),
    [options.fetchImpl]
  );

  const client = useMemo(
    () =>
      new RpcHttpClient({
        endpoint,
        codec,
        fetchImpl,
        defaultTimeoutMs,
        getAuthToken
      }),
    [endpoint, codec, fetchImpl, defaultTimeoutMs, getAuthToken]
  );

  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const call = useCallback<HttpCall>(
    async (method: string, params: unknown, opts?: HttpCallOptions) => {
      try {
        const result = await client.call(method, params, opts as HttpCallOptions);
        return result;
      } catch (err) {
        throw err;
      }
    },
    []
  );

  const notify = useCallback(
    async (
      method: string,
      params: unknown,
      opts?: HttpNotifyOptions
    ) => {
      await client.notify(method, params, opts);
    },
    []
  );


  return { client, call, notify };
};

export type UseRpcHttp = ReturnType<typeof useRpcHttp>;
