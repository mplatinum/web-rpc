import { JsonRpcCodec, MsgpackRpcCodec } from '/dist/client/codecs.js';

export class BrowserRpcClient {
  constructor(url, options = {}) {
    this.url = url;
    this.codec = options.codec ?? new JsonRpcCodec();
    this.protocol = options.protocol ?? (this.codec instanceof MsgpackRpcCodec ? 'msgpack' : undefined);
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 4000;
    this.pending = new Map();
    this.nextId = 1;
    this.socket = null;
    this.onNotification = undefined;
    this.onStateChange = undefined;
  }

  connect() {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const socket = this.protocol ? new WebSocket(this.url, this.protocol) : new WebSocket(this.url);
      this.socket = socket;
      socket.binaryType = 'arraybuffer';

      socket.addEventListener('open', () => {
        this._setState('open');
        resolve();
      });

      socket.addEventListener('close', () => {
        this._setState('closed');
        this._rejectPending(new Error('Socket closed'));
      });

      socket.addEventListener('error', err => {
        this._setState('error');
        reject(err);
      });

      socket.addEventListener('message', evt => {
        void this._handleMessage(evt.data);
      });
    });
  }

  close() {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }

  async call(method, params, opts = {}) {
    const id = this.nextId++;
    const payload = { id, method, params };
    this._send(payload);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout after ${opts.timeoutMs ?? this.defaultTimeoutMs}ms`));
      }, opts.timeoutMs ?? this.defaultTimeoutMs);

      this.pending.set(id, { resolve, reject, timeout });
    });
  }

  notify(method, params) {
    this._send({ method, params });
  }

  _send(payload) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not connected');
    }
    this.socket.send(this.codec.encodeRequest(payload));
  }

  async _handleMessage(raw) {
    let payload;
    try {
      const normalized = raw instanceof Blob ? await raw.arrayBuffer() : raw;
      payload = await this.codec.decode(normalized);
    } catch (err) {
      console.error('Failed to decode payload', err);
      return;
    }

    if (payload && typeof payload === 'object') {
      if ('result' in payload || 'error' in payload) {
        const pending = this.pending.get(payload.id);
        if (!pending) return;

        if ('result' in payload) {
          pending.resolve(payload.result);
        } else {
          pending.reject(payload.error);
        }

        if (pending.timeout) clearTimeout(pending.timeout);
        this.pending.delete(payload.id);
        return;
      }

      if ('method' in payload && this.onNotification) {
        this.onNotification(payload);
      }
    }
  }

  _rejectPending(err) {
    for (const [id, pending] of this.pending.entries()) {
      if (pending.timeout) clearTimeout(pending.timeout);
      pending.reject(err);
      this.pending.delete(id);
    }
  }

  _setState(state) {
    if (this.onStateChange) this.onStateChange(state);
  }
}

export { JsonRpcCodec, MsgpackRpcCodec };
