import { useEffect, useMemo, useState } from "react";
import { MsgpackRpc } from "@mplatinum/web-rpc/client";
import { RpcError } from "@mplatinum/web-rpc";
import { useRpcHttp, useRpcWebSocket } from "@mplatinum/react-web-rpc";
import {
  RequestSchemas,
  ResponseSchemas,
  NotificationSchemas,
  type RpcMethod,
  type RpcResponse,
} from "./rpcSchemas";

type HistoryEntry = {
  type: "http" | "ws" | "notify";
  method: string;
  payload: unknown;
  direction: "server" | "client";
  at: number;
};

const methodPresets: { method: RpcMethod; label: string; example: string }[] = [
  { method: "ping", label: "ping", example: "{}" },
  { method: "sum", label: "sum", example: '{"a":2,"b":3}' },
  { method: "echo", label: "echo", example: '{"message":"hello"}' },
  { method: "set-user", label: "set-user", example: '{"name":"alice"}' },
  { method: "whoami", label: "whoami", example: "{}" },
];

const defaultRpcEndpoint = "http://localhost:3000/rpc";
const defaultWsUrl = "ws://localhost:3000";

const formatJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const parseParams = (method: RpcMethod, raw: string): unknown => {
  const trimmed = raw.trim();
  const parsedInput = trimmed ? JSON.parse(trimmed) : {};
  const schema = RequestSchemas[method];
  const parsed = schema.safeParse(parsedInput);
  if (!parsed.success) {
    throw new Error(parsed.error.message);
  }
  return parsed.data;
};

function App() {
  const codec = useMemo(() => new MsgpackRpc(), []);
  const [httpEndpoint, setHttpEndpoint] = useState(defaultRpcEndpoint);
  const [wsUrl, setWsUrl] = useState(defaultWsUrl);
  const [method, setMethod] = useState<RpcMethod>("ping");
  const [paramsInput, setParamsInput] = useState("{}");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [lastHttpResult, setLastHttpResult] = useState<RpcResponse | null>(
    null
  );
  const [loading, setLoading] = useState<boolean>(false);

  const appendHistory = (entry: Omit<HistoryEntry, "at">) => {
    setHistory((prev) => [{ ...entry, at: Date.now() }, ...prev.slice(0, 7)]);
  };

  const appendAllHistory = (entries: Omit<HistoryEntry, "at">[]) => {
    setHistory((prev) => [
      ...entries.map((entry) => ({ ...entry, at: Date.now() })),
      ...prev.slice(0, 7),
    ]);
  };

  const http = useRpcHttp({
    endpoint: httpEndpoint,
    codec,
  });

  const ws = useRpcWebSocket({
    url: wsUrl,
    codec,
    protocols: ["msgpack"],
    autoConnect: true,
    notificationHandlers: {
      "server-ready": (params) => {
        console.log(params.message);
        appendHistory({
          type: "notify",
          method: "server-ready",
          payload: params,
          direction: "server",
        });
      },
    },
    notificationSchemas: NotificationSchemas,
    notificationFallback: (notif) => {
      appendHistory({
        type: "notify",
        method,
        payload: notif,
        direction: "server",
      });
    },
    onAutoConnectError: (err) => {
      console.error(err);
    },
  });

  useEffect(() => {
    async function firstPing() {
      const ping = {
        message: "ping",
      };
      const result = await http.call("ping", ping, {
        schema: ResponseSchemas.ping,
      });
      setLastHttpResult(result);
    }
    async function testBatch() {
      const results = await Promise.all(
        new Array(10).fill(null).map(async () => {
          const result = await http.call(
            "ping",
            { message: "ping" },
            { schema: ResponseSchemas[method] }
          );
          return result;
        })
      );
      console.log(results);
      appendAllHistory(
        results.map((result) => ({
          type: "http",
          method,
          payload: result,
          direction: "server",
        }))
      );
    }
    firstPing();
    //testBatch();
  }, []);

  const runHttp = async (asNotify: boolean) => {
    try {
      const params = parseParams(method, paramsInput);
      if (asNotify) {
        await http.notify(method, params);
        appendHistory({
          type: "notify",
          method,
          payload: params,
          direction: "client",
        });
        return;
      }
      setLoading(true);
      const result = await http.call(method, params, {
        schema: ResponseSchemas[method],
      });
      setLastHttpResult(result);
      appendHistory({
        type: "http",
        method,
        payload: result,
        direction: "server",
      });
    } catch (err) {
      if (err instanceof Error || err instanceof RpcError) {
        alert(err.message);
      }
      console.error(err);
    }
    setLoading(false);
  };

  const ensureWsConnected = async () => {
    if (ws.connected || ws.status === "connecting") return;
    try {
      await ws.connect();
    } catch (err) {
      console.log("Caught error");
      console.error(err);
    }
  };

  const runWs = async (asNotify: boolean) => {
    try {
      const params = parseParams(method, paramsInput);
      await ensureWsConnected();

      if (asNotify) {
        await ws.notify(method, params);
        appendHistory({
          type: "notify",
          method,
          payload: params,
          direction: "client",
        });
        return;
      }

      const result = await ws.call(method, params, {
        schema: ResponseSchemas[method],
      });
      appendHistory({
        type: "ws",
        method,
        payload: result,
        direction: "server",
      });
    } catch (err) {
      if (err instanceof Error || err instanceof RpcError) {
        alert(err.message);
      }
      console.error(err);
    }
  };

  const connectionPill = ws.connected
    ? "pill ready"
    : ws.status === "connecting"
    ? "pill warn"
    : "pill";
  return (
    <div className="page">
      <header>
        <div>
          <h1>Web RPC React Hooks</h1>
          <p>
            Call the demo RPC server over HTTP or WebSocket using React hooks.
          </p>
        </div>
        <div className="badge">Msgpack</div>
      </header>

      <section className="panel">
        <div className="field">
          <label>HTTP endpoint</label>
          <input
            value={httpEndpoint}
            onChange={(e) => setHttpEndpoint(e.target.value)}
            spellCheck={false}
          />
        </div>
        <div className="field">
          <label>WebSocket URL</label>
          <div className="inline">
            <input
              value={wsUrl}
              onChange={(e) => setWsUrl(e.target.value)}
              spellCheck={false}
            />
            <button
              className={connectionPill}
              onClick={() =>
                ws.connected ? ws.disconnect() : ensureWsConnected()
              }
            >
              {ws.connected
                ? "Disconnect"
                : ws.status === "connecting"
                ? "Connecting…"
                : "Connect"}
            </button>
          </div>
          <small className="muted">Status: {ws.status}</small>
        </div>
      </section>

      <section className="panel">
        <div className="field">
          <label>Method</label>
          <div className="inline">
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as RpcMethod)}
            >
              {methodPresets.map((entry) => (
                <option key={entry.method} value={entry.method}>
                  {entry.label}
                </option>
              ))}
            </select>
            <button
              onClick={() =>
                setParamsInput(
                  methodPresets.find((m) => m.method === method)?.example ??
                    "{}"
                )
              }
            >
              Load example params
            </button>
          </div>
        </div>
        <div className="field">
          <label>Params (JSON)</label>
          <textarea
            rows={6}
            value={paramsInput}
            onChange={(e) => setParamsInput(e.target.value)}
            spellCheck={false}
          />
          <small className="muted">
            Validated with Zod schemas from the server.
          </small>
        </div>
        <div className="actions">
          <div className="stack">
            <h3>HTTP</h3>
            <div className="inline">
              <button onClick={() => void runHttp(false)} disabled={loading}>
                {loading ? "Calling…" : "Call"}
              </button>
              <button className="ghost" onClick={() => void runHttp(true)}>
                Notify
              </button>
            </div>
            {lastHttpResult ? (
              <pre className="result">{formatJson(lastHttpResult)}</pre>
            ) : (
              <div className="placeholder">Result will appear here.</div>
            )}
          </div>
          <div className="stack">
            <h3>WebSocket</h3>
            <div className="inline">
              <button
                onClick={() => void runWs(false)}
                disabled={ws.status === "connecting"}
              >
                {ws.status === "connecting" ? "Connecting…" : "Call"}
              </button>
              <button className="ghost" onClick={() => void runWs(true)}>
                Notify
              </button>
            </div>
            {history.find((h) => h.type === "ws") ? (
              <pre className="result">
                {formatJson(
                  history.find((h) => h.type === "ws")?.payload ?? {}
                )}
              </pre>
            ) : (
              <div className="placeholder">
                Results from WebSocket calls will appear here.
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="subtitle">Recent activity</div>
        {history.length === 0 ? (
          <div className="placeholder">Call a method to see activity.</div>
        ) : (
          <ul className="history">
            {history.map((item) => (
              <li key={item.at + `${Math.random()}`} className={item.type}>
                <div className="muted">
                  {new Date(item.at).toLocaleTimeString()}
                </div>
                <div className="inline">
                  <span className="pill">{item.type.toUpperCase()}</span>
                  <span className="pill">{item.direction}</span>
                  <code>{item.method}</code>
                </div>
                <pre>{formatJson(item.payload)}</pre>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default App;
