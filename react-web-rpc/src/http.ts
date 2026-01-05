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

export type RpcHttpState<TResult = unknown> = {
  lastResult?: TResult;
  lastError?: Error | RpcError;
  lastRequest?: {
    method: string;
    params: unknown;
  };
  loading: boolean;
};

const defaultState: RpcHttpState = { loading: false };
const createDefaultState = (): RpcHttpState => ({ ...defaultState });

export const useRpcHttp = (options: UseRpcHttpOptions) => {
  const { endpoint, codec = new JsonRpc(), fetchImpl = fetch, defaultTimeoutMs, getAuthToken } = options;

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

  const call = useCallback(
    async <TSchema extends ZodType>(
      method: string,
      params: unknown,
      opts?: HttpCallOptions<TSchema>
    ): Promise<TSchema extends ZodType ? z.infer<TSchema> : unknown> => {
      setSafeState(prev => ({ ...prev, loading: true, lastError: undefined }));
      try {
        const result = await client.call(method, params, opts);
        setSafeState(() => ({
          loading: false,
          lastResult: result,
          lastError: undefined,
          lastRequest: { method, params }
        }));
        return result;
      } catch (err) {
        setSafeState(() => ({
          loading: false,
          lastResult: undefined,
          lastError: err as Error,
          lastRequest: { method, params }
        }));
        throw err;
      }
    },
    [client, setSafeState]
  );

  const notify = useCallback(
    async (method: string, params: unknown, opts?: HttpNotifyOptions) => {
      await client.notify(method, params, opts);
      setSafeState(prev => ({
        ...prev,
        lastRequest: { method, params },
        lastError: undefined
      }));
    },
    [client, setSafeState]
  );

  const reset = useCallback(() => setState(createDefaultState), []);

  return { client, call, notify, reset, ...state };
};

export type UseRpcHttp = ReturnType<typeof useRpcHttp>;
