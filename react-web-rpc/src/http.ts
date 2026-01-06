import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { JsonRpc, RpcError, type RpcCodec } from '@mplatinum/web-rpc';
import { RpcHttpClient, type HttpCallOptions, type HttpNotifyOptions } from '@mplatinum/web-rpc/client/http';
import { type z, type ZodType } from 'zod';

export type UseRpcHttpOptions = {
  endpoint: string;
  codec?: RpcCodec;
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
  getAuthToken?: () => string | Promise<string>;
};

export type RpcHttpState = {
  loading: boolean;
};

const defaultState: RpcHttpState = { loading: false };
const createDefaultState = (): RpcHttpState => ({ ...defaultState });

export const useRpcHttp = (options: UseRpcHttpOptions) => {
  const { endpoint, fetchImpl = fetch, defaultTimeoutMs, getAuthToken } = options;

  const codec = useMemo(() => 
    options.codec ?? new JsonRpc(),
    [options.codec]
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

  const [state, setState] = useState<RpcHttpState>(createDefaultState);

  const setSafeState = useCallback(
    (updater: (prev: RpcHttpState) => RpcHttpState) => {
      if (!mountedRef.current) return;
      setState(updater);
    },
    []
  );

  type HttpCallWithSchema<TSchema extends ZodType> = HttpCallOptions<TSchema> & { schema: TSchema };
  type HttpCall = {
    <TSchema extends ZodType>(method: string, params: unknown, opts: HttpCallWithSchema<TSchema>): Promise<z.infer<TSchema>>;
    (method: string, params: unknown, opts?: HttpCallOptions): Promise<unknown>;
  };

  const call = useCallback<HttpCall>(
    async (method: string, params: unknown, opts?: HttpCallOptions) => {
      setSafeState(prev => ({ ...prev, loading: true }));
      try {
        const result = await client.call(method, params, opts as HttpCallOptions);
        setSafeState(() => ({
          loading: false,
        }));
        return result;
      } catch (err) {
        setSafeState(() => ({
          loading: false,
        }));
        throw err;
      }
    },
    [client, setSafeState]
  );

  const notify = useCallback(
    async (
      method: string,
      params: unknown,
      opts?: HttpNotifyOptions
    ) => {
      await client.notify(method, params, opts);
    },
    [client, setSafeState]
  );

  const reset = useCallback(() => setState(createDefaultState), []);

  return {
    client,
    call,
    notify,
    reset,
    loading: state.loading
  };
};

export type UseRpcHttp = ReturnType<typeof useRpcHttp>;
