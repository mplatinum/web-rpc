import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { JsonRpc } from "../codec.js";
import { JsonRpcErrorCodes, RpcError, RpcErrors } from "../errors.js";
import { RpcRouter } from "../router.js";
import { WsHandler } from "../ws.js";

type MessageHandler = (data: unknown) => void;
type CloseHandler = (code?: number, reason?: string) => void;

const tick = async (ms = 0) =>
  new Promise((resolve) => setTimeout(resolve, ms));

class MockSocket {
  public sent: unknown[] = [];
  public closed?: { code?: number; reason?: string };
  private messageHandlers: MessageHandler[] = [];
  private closeHandlers: CloseHandler[] = [];
  private errorHandlers: Array<(err: unknown) => void> = [];
  readonly readyState = 1;

  on(
    event: "message" | "close" | "error",
    listener: MessageHandler | CloseHandler | ((err: unknown) => void)
  ): void {
    if (event === "message")
      this.messageHandlers.push(listener as MessageHandler);
    if (event === "close") this.closeHandlers.push(listener as CloseHandler);
    if (event === "error")
      this.errorHandlers.push(listener as (err: unknown) => void);
  }

  addEventListener(
    event: "message" | "close" | "error",
    listener: MessageHandler | CloseHandler | ((err: unknown) => void)
  ): void {
    this.on(event, listener);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.closeHandlers.forEach((handler) => handler(code, reason));
  }

  emitMessage(data: unknown): void {
    this.messageHandlers.forEach((handler) => handler(data));
  }

  emitClose(code?: number, reason?: string): void {
    this.closeHandlers.forEach((handler) => handler(code, reason));
  }

  emitError(err: unknown): void {
    this.errorHandlers.forEach((handler) => handler(err));
  }
}

test("dispatches incoming request and replies with result", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  router.on(
    "echo",
    z.object({
      value: z.number(),
    }),
    (_state, params) => params
  );

  const socket = new MockSocket();
  new WsHandler(router, socket, {});

  socket.emitMessage(
    await codec.encodeRequest({ id: 1, method: "echo", params: { value: 1 } })
  );
  await tick();

  assert.equal(socket.sent.length, 1);
  const payload = JSON.parse(String(socket.sent[0]));
  assert.equal(payload.id, 1);
  assert.deepEqual(payload.result, { value: 1 });
});

test("ignores notifications by not responding", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  router.on(
    "notify",
    z.object({
      value: z.number(),
    }),
    () => "ok"
  );

  const socket = new MockSocket();
  new WsHandler(router, socket, {});

  socket.emitMessage(
    await codec.encodeRequest({ method: "notify", params: { value: 1 } })
  );
  await tick();

  assert.equal(socket.sent.length, 0);
});

test("sends encoded RpcError when router throws", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  router.on("fail", z.void(), () => {
    throw new RpcError({ error: RpcErrors.INVALID_REQUEST, message: "bad" });
  });

  const socket = new MockSocket();
  new WsHandler(router, socket, {});

  socket.emitMessage(await codec.encodeRequest({ id: 2, method: "fail" }));
  await tick();

  const payload = JSON.parse(String(socket.sent[0]));
  assert.equal(payload.id, 2);
  assert.ok("error" in payload);
  assert.equal(payload.error.code, -32600);
});

test("preserves non-RpcError messages when sending errors", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  router.on("fail", z.void(), () => {
    throw new Error("boom");
  });

  const socket = new MockSocket();
  new WsHandler(router, socket, {});

  socket.emitMessage(await codec.encodeRequest({ id: 3, method: "fail" }));
  await tick();

  const payload = JSON.parse(String(socket.sent[0]));
  assert.equal(payload.error.code, JsonRpcErrorCodes[RpcErrors.INTERNAL_ERROR]);
  assert.equal(payload.error.message, "boom");
});

test("ignores parse errors by default", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();

  new WsHandler(router, socket, {});
  socket.emitMessage(Buffer.from("not json"));
  await tick();

  assert.equal(socket.sent.length, 0);
  assert.equal(socket.closed, undefined);
});

test("sends error on parse error when configured", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();

  new WsHandler(router, socket, {}, { sendParseErrors: true });
  socket.emitMessage(Buffer.from("not json"));
  await tick();

  assert.equal(socket.sent.length, 1);
  const payload = JSON.parse(String(socket.sent[0]));
  assert.ok("error" in payload);
  assert.equal(socket.closed, undefined);
});

test("resolves server-initiated call responses", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();

  const handler = new WsHandler(router, socket, {});
  const pending = handler.callClient("ping", { foo: "bar" });
  await tick();

  assert.equal(socket.sent.length, 1);
  const requestPayload = JSON.parse(String(socket.sent[0]));
  assert.equal(requestPayload.method, "ping");

  socket.emitMessage(await codec.encodeResponse(requestPayload.id, "pong"));
  const result = await pending;
  assert.equal(result, "pong");
});

test("rejects server-initiated call errors", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();
  const handler = new WsHandler(router, socket, {});

  const pending = handler.callClient("ping", {});
  await tick();
  const req = JSON.parse(String(socket.sent[0]));

  socket.emitMessage(
    await codec.encodeError(
      req.id,
      new RpcError({ error: RpcErrors.UNAUTHORIZED, message: "nope" })
    )
  );

  await assert.rejects(
    () => pending,
    (err: unknown) =>
      err instanceof RpcError && err.error === RpcErrors.UNAUTHORIZED
  );
});

test("times out pending server call", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();
  const handler = new WsHandler(
    router,
    socket,
    {},
    { serverCallTimeoutMs: 10 }
  );

  await assert.rejects(
    () => handler.callClient("slow", {}, { timeoutMs: 5 }),
    (err: unknown) =>
      err instanceof Error && err.message.includes("timed out after 5ms")
  );
});

test("default handler receives unmatched responses", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();
  const seen: unknown[] = [];

  new WsHandler(router, socket, {}).withDefault((data) => seen.push(data));
  socket.emitMessage(await codec.encodeResponse(999, { stray: true }));
  await tick();

  assert.equal(seen.length, 1);
});

test("rejects pending calls when socket closes", async () => {
  const codec = new JsonRpc();
  const router = new RpcRouter({ codec });
  const socket = new MockSocket();
  const handler = new WsHandler(router, socket, {});

  const pending = handler.callClient("ping", {});
  await tick();
  socket.emitClose();

  await assert.rejects(
    () => pending,
    (err: unknown) => err instanceof RpcError && err.message === "Socket closed"
  );
});
