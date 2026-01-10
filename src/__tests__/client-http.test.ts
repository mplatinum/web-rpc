/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { JsonRpc } from '../codec.js';
import { RpcError, RpcErrors } from '../errors.js';
import { RpcHttpClient } from '../client/http.js';

type FetchArgs = { url: string; options: RequestInit };

const textResponse = (body: string) =>
  ({
    text: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  } as Response);

test('call posts request and returns result', async () => {
  const codec = new JsonRpc();
  let captured: FetchArgs | undefined;

  const fetchImpl = async (url: string, options: RequestInit) => {
    captured = { url, options };
    const payload = JSON.parse(String(options.body));
    return textResponse(await codec.encodeResponse(payload.id, { ok: true }));
  };

  const client = new RpcHttpClient({
    endpoint: 'https://api.test/rpc',
    fetchImpl: fetchImpl as any,
    codec,
  });
  const result = await client.call('hello', { a: 1 });

  assert.equal(result && (result as any).ok, true);
  assert.ok(captured);
  assert.equal(captured!.url, 'https://api.test/rpc');
  assert.equal(captured!.options.method, 'POST');
  const sent = JSON.parse(String(captured!.options.body));
  assert.equal(sent.method, 'hello');
});

test('call validates response when schema is supplied', async () => {
  const codec = new JsonRpc();
  const fetchImpl = async (_url: string, options: RequestInit) => {
    const payload = JSON.parse(String(options.body));
    return textResponse(await codec.encodeResponse(payload.id, { ok: 'nope' }));
  };

  const client = new RpcHttpClient({
    endpoint: 'https://api.test/rpc',
    fetchImpl: fetchImpl as any,
    codec,
  });
  const schema = z.object({ ok: z.boolean() });

  await assert.rejects(
    () => client.call('hello', { a: 1 }, { schema }),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('call throws RpcError from server error payload', async () => {
  const codec = new JsonRpc();
  const fetchImpl = async (_url: string, options: RequestInit) => {
    const payload = JSON.parse(String(options.body));
    return textResponse(
      await codec.encodeError(
        payload.id,
        new RpcError({ error: RpcErrors.INVALID_PARAMS, message: 'bad' })
      )
    );
  };

  const client = new RpcHttpClient({
    endpoint: 'http://x',
    fetchImpl: fetchImpl as any,
    codec,
  });

  await assert.rejects(
    () => client.call('fail', {}),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.INVALID_PARAMS
  );
});

test('wraps transport errors into RpcError', async () => {
  const client = new RpcHttpClient({
    endpoint: 'http://x',
    fetchImpl: (async () => {
      throw new Error('boom');
    }) as any,
    codec: new JsonRpc(),
  });

  await assert.rejects(
    () => client.call('oops', {}),
    (err: unknown) =>
      err instanceof RpcError &&
      err.error === RpcErrors.INTERNAL_ERROR &&
      err.message === 'boom'
  );
});

test('sends authorization header when getAuthToken is provided', async () => {
  const codec = new JsonRpc();
  let capturedHeaders: HeadersInit | undefined;

  const fetchImpl = async (_url: string, options: RequestInit) => {
    capturedHeaders = options.headers;
    const payload = JSON.parse(String(options.body));
    return textResponse(await codec.encodeResponse(payload.id, { ok: true }));
  };

  const client = new RpcHttpClient({
    endpoint: 'https://secure',
    fetchImpl: fetchImpl as any,
    codec,
    getAuthToken: () => 'token123',
  });

  const result = await client.call('secure', {});
  assert.equal((result as any).ok, true);
  const headers = capturedHeaders as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer token123');
});

test('call merges custom headers with defaults', async () => {
  const codec = new JsonRpc();
  let capturedHeaders: HeadersInit | undefined;

  const fetchImpl = async (_url: string, options: RequestInit) => {
    capturedHeaders = options.headers;
    const payload = JSON.parse(String(options.body));
    return textResponse(await codec.encodeResponse(payload.id, { ok: true }));
  };

  const client = new RpcHttpClient({
    endpoint: 'https://headers',
    fetchImpl: fetchImpl as any,
    codec,
    getAuthToken: () => 'abc123',
  });

  const customHeaders =
    typeof Headers !== 'undefined'
      ? new Headers({
          'x-trace-id': 'trace-1',
          'content-type': 'text/plain',
        })
      : ({
          'x-trace-id': 'trace-1',
          'content-type': 'text/plain',
        } as HeadersInit);

  await client.call('hello', {}, { headers: customHeaders });

  const headers = capturedHeaders as Record<string, string>;
  assert.equal(headers['x-trace-id'], 'trace-1');
  assert.equal(headers['content-type'], codec.contentType);
  assert.equal(headers.Authorization, 'Bearer abc123');
});

test('notify posts payload without waiting for response', async () => {
  const codec = new JsonRpc();
  let notified = false;
  let capturedBody: unknown;

  const fetchImpl = async (_url: string, options: RequestInit) => {
    notified = true;
    capturedBody = options.body;
    return textResponse(await codec.encodeResponse(null, null));
  };

  const client = new RpcHttpClient({
    endpoint: 'http://notify',
    fetchImpl: fetchImpl as any,
    codec,
  });
  await client.notify('log', { value: 1 });

  assert.equal(notified, true);
  const payload = JSON.parse(String(capturedBody));
  assert.equal(payload.method, 'log');
  assert.equal(payload.id, undefined);
});

test('call aborts on timeout', async () => {
  const codec = new JsonRpc();
  const fetchImpl = (_url: string, options: RequestInit) =>
    new Promise((_resolve, reject) => {
      (options.signal as AbortSignal)?.addEventListener('abort', () =>
        reject(new Error('aborted'))
      );
    });

  const client = new RpcHttpClient({
    endpoint: 'http://slow',
    fetchImpl: fetchImpl as any,
    codec,
    defaultTimeoutMs: 5,
  });

  await assert.rejects(
    () => client.call('slow', {}),
    (err: unknown) =>
      err instanceof RpcError &&
      err.error === RpcErrors.INTERNAL_ERROR &&
      err.message === 'aborted'
  );
});
