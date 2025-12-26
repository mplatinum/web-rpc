import { encode as msgpackEncode, decode as msgpackDecode } from '@msgpack/msgpack';
import { RpcPayload, RpcRequestPayload } from '../codec';

export interface BrowserCodec {
  contentType: string;
  encodeRequest(payload: RpcRequestPayload): unknown;
  decode(data: unknown): RpcPayload;
}

export class JsonRpcCodec implements BrowserCodec {
  public readonly contentType = 'application/json';

  encodeRequest(payload: RpcRequestPayload): string {
    return JSON.stringify({ jsonrpc: '2.0', ...payload });
  }

  decode(data: unknown): RpcPayload {
    if (typeof data === 'string') return JSON.parse(data) as RpcPayload;

    if (data && typeof (data as any).data === 'string') {
      return JSON.parse((data as any).data) as RpcPayload;
    }

    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const view = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      const text = new TextDecoder().decode(view);
      return JSON.parse(text) as RpcPayload;
    }

    throw new Error('Unsupported payload type for JSON codec');
  }
}

export class MsgpackRpcCodec implements BrowserCodec {
  public readonly contentType = 'application/msgpack';

  encodeRequest(payload: RpcRequestPayload): Uint8Array {
    return msgpackEncode({ jsonrpc: '2.0', ...payload });
  }

  decode(data: unknown): RpcPayload {
    if (data && typeof data === 'object') {
      // Handle MessageEvent or wrapper objects that carry the raw data
      if ('data' in (data as any)) {
        return this.decode((data as any).data);
      }

      if (ArrayBuffer.isView(data)) {
        const view = data as ArrayBufferView;
        return msgpackDecode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)) as RpcPayload;
      }

      if (typeof (data as ArrayBuffer).byteLength === 'number' && data instanceof ArrayBuffer === false) {
        // Some runtimes deliver ArrayBuffer-like objects (e.g., SharedArrayBuffer)
        return msgpackDecode(new Uint8Array(data as ArrayBuffer)) as RpcPayload;
      }
    }

    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const view = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      return msgpackDecode(view) as RpcPayload;
    }

    if (typeof data === 'string') {
      return JSON.parse(data) as RpcPayload;
    }

    throw new Error('Unsupported payload type for msgpack codec');
  }
}
