import { RpcClient, MsgpackRpc } from '@mplatinum/web-rpc/client';

const httpEndpoint = document.getElementById('http-endpoint');
const httpUser = document.getElementById('http-user');
const httpMethod = document.getElementById('http-method');
const httpParams = document.getElementById('http-params');
const httpCallBtn = document.getElementById('http-call');
const httpNotifyBtn = document.getElementById('http-notify');

const wsUrl = document.getElementById('ws-url');
const wsMethod = document.getElementById('ws-method');
const wsParams = document.getElementById('ws-params');
const wsConnect = document.getElementById('ws-connect');
const wsDisconnect = document.getElementById('ws-disconnect');
const wsCallBtn = document.getElementById('ws-call');
const wsNotifyBtn = document.getElementById('ws-notify');
const wsStatus = document.getElementById('ws-status');
const wsDot = document.getElementById('ws-dot');

const logEl = document.getElementById('log');

let wsClient = null;
const rpcCodec = new MsgpackRpc();

const formatTime = () => new Date().toLocaleTimeString();

function log(type, message, payload) {
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  const time = document.createElement('div');
  time.className = 'time';
  time.textContent = formatTime();
  const label = document.createElement('div');
  label.innerHTML = `<span class="label">${type}</span>${message}`;
  entry.appendChild(time);
  entry.appendChild(label);

  if (payload !== undefined) {
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.margin = '6px 0 0';
    pre.textContent = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    entry.appendChild(pre);
  }

  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
}

function parseParams(input) {
  const trimmed = input.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`Params must be valid JSON: ${(err && err.message) || err}`);
  }
}

async function doHttpCall(isNotify) {
  const endpoint = httpEndpoint.value.trim();
  const method = httpMethod.value.trim();
  if (!endpoint || !method) {
    log('error', 'HTTP endpoint and method are required');
    return;
  }

  let params;
  try {
    params = parseParams(httpParams.value);
  } catch (err) {
    log('error', err.message);
    return;
  }

  const payload = {
    method,
    params,
    ...(isNotify ? {} : { id: Date.now() })
  };

  const headers = { 'content-type': rpcCodec.contentType };
  if (httpUser.value.trim()) headers['x-demo-user'] = httpUser.value.trim();

  log('request', `HTTP ${isNotify ? 'notify' : 'call'} ${method}`, payload);

  try {
    const encoded = rpcCodec.encodeRequest(payload);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: encoded
    });

    if (res.status === 204) {
      log('response', `HTTP ${method} -> ${res.status} (notification)`);
      return;
    }

    const buffer = await res.arrayBuffer();
    if (!buffer.byteLength) {
      log('response', `HTTP ${method} -> ${res.status} (empty body)`);
      return;
    }

    const data = rpcCodec.decode(buffer);
    if (data && typeof data === 'object' && 'error' in data) {
      log('error', `HTTP error ${data.error.message}`, data.error);
    } else {
      const result = data && typeof data === 'object' && 'result' in data ? data.result : data;
      log('response', `HTTP result for ${method}`, result);
    }
  } catch (err) {
    log('error', 'HTTP request failed', err.message || err);
  }
}

httpCallBtn.addEventListener('click', () => doHttpCall(false));
httpNotifyBtn.addEventListener('click', () => doHttpCall(true));

function setWsState(state) {
  wsStatus.textContent = state;
  wsDot.classList.toggle('ok', state === 'open');
  wsDot.classList.toggle('bad', state === 'error' || state === 'closed');
}

wsConnect.addEventListener('click', async () => {
  if (wsClient) {
    log('error', 'WebSocket already connected');
    return;
  }

  const socket = new WebSocket(wsUrl.value.trim(), 'msgpack');
  socket.binaryType = 'arraybuffer';

  wsClient = new RpcClient(socket, { codec: rpcCodec, defaultTimeoutMs: 5000 });

  wsClient.onNotification = payload => {
    log('notify', `server -> client ${payload.method}`, payload.params ?? payload);
  };

  wsClient.onStateChange = state => {
    setWsState(state);
    if (state === 'closed' || state === 'error') {
      wsClient = null;
    }
  };

  try {
    await wsClient.connect();
    setWsState('open');

    setInterval(() => {
      console.log("ABC")
      socket.send('PING');
    }, 1000)
    log('response', 'WebSocket connected');
  } catch (err) {
    setWsState('error');
    log('error', 'Failed to connect WebSocket', err.message || err);
    wsClient = null;
  }
});

wsDisconnect.addEventListener('click', () => {
  if (wsClient) {
    wsClient.close();
    wsClient = null;
    setWsState('closed');
    log('response', 'WebSocket disconnected');
  }
});

async function doWsCall(isNotify) {
  if (!wsClient) {
    log('error', 'Connect the WebSocket first');
    return;
  }

  const method = wsMethod.value.trim();
  if (!method) {
    log('error', 'Method is required for WebSocket call');
    return;
  }

  let params;
  try {
    params = parseParams(wsParams.value);
  } catch (err) {
    log('error', err.message);
    return;
  }

  log('request', `WS ${isNotify ? 'notify' : 'call'} ${method}`, params);

  try {
    if (isNotify) {
      wsClient.notify(method, params);
      log('response', `Sent notification ${method}`);
    } else {
      const result = await wsClient.call(method, params);
      log('response', `WS result for ${method}`, result);
    }
  } catch (err) {
    log('error', `WebSocket ${method} failed`, err.message || err);
  }
}

wsCallBtn.addEventListener('click', () => doWsCall(false));
wsNotifyBtn.addEventListener('click', () => doWsCall(true));

document.querySelectorAll('.quick').forEach(btn => {
  btn.addEventListener('click', () => {
    wsMethod.value = btn.dataset.method;
    wsParams.value = btn.dataset.params;
  });
});

setWsState('disconnected');
