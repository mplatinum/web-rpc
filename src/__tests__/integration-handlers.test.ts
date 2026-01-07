/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { once } from "node:events";
import { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import { RpcWebsocketClient } from "../client/index.js";
import { RpcHttpClient } from "../client/http.js";
import { JsonRpc, MsgpackRpc } from "../codec.js";
import { RpcError, RpcErrors } from "../errors.js";
import { RpcRouter } from "../router.js";
import { ExpressHandler } from "../express.js";
import { WsHandler } from "../ws.js";

const NoParams = z.union([
  z.undefined(),
  z.tuple([]),
  z.object({}).passthrough(),
]);

test("RpcHttpClient integrates with ExpressHandler", async (t) => {
  const codec = new JsonRpc();
  const router = new RpcRouter<{ user: string }>({ codec });
  const HelloMessage = z.object({ name: z.string() });
  router.on(
    "hello",
    HelloMessage,
    (state, params) => `hello ${params.name} from ${state.user}`
  );

  const handler = new ExpressHandler({
    router,
    createState: (req) => ({ user: String(req.headers["x-user"] ?? "anon") }),
  });

  const app = express();
  app.use(express.json());
  app.post("/rpc", handler.handler);

  const server = app.listen(0, "127.0.0.1");
  const ok = await waitForListen(server, t);
  if (!ok) return;
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;

  const client = new RpcHttpClient({
    endpoint: `http://127.0.0.1:${port}/rpc`,
    fetchImpl: fetch as any,
    codec,
  });

  const result = await client.call("hello", { name: "Ada" });
  assert.equal(result, "hello Ada from anon");

  await assert.rejects(
    () => client.call("missing", {}),
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.METHOD_NOT_FOUND
  );
});

test("RpcWsClient integrates with WsHandler", async (t) => {
  const codec = new JsonRpc();
  const router = new RpcRouter<{ calls: number }>({ codec });
  const SumMessage = z.object({ a: z.number(), b: z.number() });
  router.on("sum", SumMessage, (_state, params) => params.a + params.b);

  let wss: WebSocketServer | null = null;
  try {
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  } catch (err: any) {
    if (err && err.code === "EPERM") {
      t.skip("Cannot bind to loopback in this environment");
      return;
    }
    throw err;
  }
  if (!wss) return;
  const ready = await waitForListen(wss, t);
  if (!ready) return;
  t.after(() => wss.close());

  wss.on("connection", (socket) => {
    const handler = new WsHandler(router, socket as any, { calls: 0 });
    void handler.notifyClient("welcome", { ok: true });
  });

  const { port } = wss.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  t.after(() => ws.close());

  const client = new RpcWebsocketClient(ws as any, {
    codec,
    defaultTimeoutMs: 500,
  });
  const notifications: any[] = [];
  client.onNotification((payload) => {
    notifications.push(payload);
  });

  await client.connect();
  const sum = await client.call("sum", { a: 2, b: 3 });
  assert.equal(sum, 5);

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(notifications.length > 0);
  assert.equal((notifications[0] as any).method, "welcome");

  client.close();
});

test("Msgpack HTTP roundtrip decodes response with codec", async (t) => {
  const codec = new MsgpackRpc();
  const router = new RpcRouter<{ user?: string }>({ codec });
  router.on("ping", NoParams, () => "pong");

  const handler = new ExpressHandler({
    router,
    createState: () => ({}),
  });

  const app = express();
  app.use(express.raw({ type: () => true }));
  app.post("/rpc", handler.handler);

  let server;
  try {
    server = app.listen(0, "127.0.0.1");
  } catch (err: any) {
    if (err && err.code === "EPERM") {
      t.skip("Cannot bind to loopback in this environment");
      return;
    }
    throw err;
  }
  const ok = await waitForListen(server, t);
  if (!ok) return;
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;

  const payload = await codec.encodeRequest({ id: 1, method: "ping" });
  const res = await fetch(`http://127.0.0.1:${port}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/msgpack; charset=utf-8" },
    body: payload as any,
  });

  const buf = new Uint8Array(await res.arrayBuffer());
  const decoded = await codec.decode(buf);
  assert.ok("result" in decoded);
  assert.equal((decoded as any).result, "pong");
});

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const waitForListen = async (
  emitter: { once: Function },
  t: any
): Promise<boolean> => {
  try {
    await Promise.race([
      once(emitter as any, "listening"),
      once(emitter as any, "error").then(([err]: any) => {
        if (err && err.code === "EPERM") {
          t.skip("Cannot bind to loopback in this environment");
          return Promise.reject("skip");
        }
        return Promise.reject(err);
      }),
    ]);
    return true;
  } catch (err) {
    if (err === "skip") return false;
    throw err;
  }
};
