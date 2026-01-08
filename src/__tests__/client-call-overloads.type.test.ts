import { z } from 'zod';
import type { RpcHttpClient } from '../client/http.js';
import type { RpcWebsocketClient } from '../client/ws.js';

type Assert<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;

const resultSchema = z.object({ ok: z.boolean() });
const sumSchema = z.object({ total: z.number() });
const profileSchema = z.object({ name: z.string(), age: z.number() });

// These functions are never executed; they exist to ensure the call overloads infer types correctly.
function assertHttpCallInference(client: RpcHttpClient) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withSchema = client.call('withSchema', {}, { schema: resultSchema });
  type WithSchema = Assert<Equal<Awaited<typeof withSchema>, { ok: boolean }>>;
  void (null as unknown as WithSchema);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withSchemaAndOptions = client.call(
    'withSchema',
    {},
    { schema: resultSchema, timeoutMs: 10 }
  );
  type WithSchemaAndOptions = Assert<
    Equal<Awaited<typeof withSchemaAndOptions>, { ok: boolean }>
  >;
  void (null as unknown as WithSchemaAndOptions);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withoutSchema = client.call('withoutSchema', {});
  type WithoutSchema = Assert<Equal<Awaited<typeof withoutSchema>, unknown>>;
  void (null as unknown as WithoutSchema);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withoutSchemaButOptions = client.call(
    'withoutSchema',
    {},
    { timeoutMs: 5 }
  );
  type WithoutSchemaButOptions = Assert<
    Equal<Awaited<typeof withoutSchemaButOptions>, unknown>
  >;
  void (null as unknown as WithoutSchemaButOptions);
}

function assertWsCallInference(client: RpcWebsocketClient) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withSchema = client.call('withSchema', {}, { schema: resultSchema });
  type WithSchema = Assert<Equal<Awaited<typeof withSchema>, { ok: boolean }>>;
  void (null as unknown as WithSchema);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withSchemaAndOptions = client.call(
    'withSchema',
    {},
    { schema: resultSchema, timeoutMs: 15 }
  );
  type WithSchemaAndOptions = Assert<
    Equal<Awaited<typeof withSchemaAndOptions>, { ok: boolean }>
  >;
  void (null as unknown as WithSchemaAndOptions);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withoutSchema = client.call('withoutSchema', {});
  type WithoutSchema = Assert<Equal<Awaited<typeof withoutSchema>, unknown>>;
  void (null as unknown as WithoutSchema);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const withoutSchemaButOptions = client.call(
    'withoutSchema',
    {},
    { timeoutMs: 25 }
  );
  type WithoutSchemaButOptions = Assert<
    Equal<Awaited<typeof withoutSchemaButOptions>, unknown>
  >;
  void (null as unknown as WithoutSchemaButOptions);
}

async function httpWithSchemas(client: RpcHttpClient) {
  const sum = await client.call('sum', { a: 1, b: 2 }, { schema: sumSchema });
  type Sum = Assert<Equal<typeof sum, { total: number }>>;
  void (null as unknown as Sum);
  const total = sum.total.toFixed();
  void total;

  const profile = await client.call(
    'profile',
    { userId: '123' },
    { schema: profileSchema, timeoutMs: 50 }
  );
  type Profile = Assert<Equal<typeof profile, { name: string; age: number }>>;
  void (null as unknown as Profile);
  const age = profile.age + 1;
  void age;
}

async function httpWithoutSchemas(client: RpcHttpClient) {
  const unknownResult = await client.call('no-schema', { value: 1 });
  type Unknown = Assert<Equal<typeof unknownResult, unknown>>;
  void (null as unknown as Unknown);
  // @ts-expect-error accessing properties on unknown should be a type error
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  unknownResult.total;
}

async function wsWithSchemas(client: RpcWebsocketClient) {
  const sum = await client.call(
    'sum',
    { a: 1, b: 2 },
    { schema: sumSchema, timeoutMs: 20 }
  );
  type Sum = Assert<Equal<typeof sum, { total: number }>>;
  void (null as unknown as Sum);
  const total = sum.total.toFixed();
  void total;

  const profile = await client.call(
    'profile',
    { userId: 'abc' },
    { schema: profileSchema }
  );
  type Profile = Assert<Equal<typeof profile, { name: string; age: number }>>;
  void (null as unknown as Profile);
  const nameUpper = profile.name.toUpperCase();
  void nameUpper;
}

async function wsWithoutSchemas(client: RpcWebsocketClient) {
  const unknownResult = await client.call(
    'no-schema',
    { value: 2 },
    { timeoutMs: 10 }
  );
  type Unknown = Assert<Equal<typeof unknownResult, unknown>>;
  void (null as unknown as Unknown);
  // @ts-expect-error accessing properties on unknown should be a type error
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  unknownResult.total;
}

void httpWithSchemas;
void httpWithoutSchemas;
void wsWithSchemas;
void wsWithoutSchemas;
void assertHttpCallInference;
void assertWsCallInference;
