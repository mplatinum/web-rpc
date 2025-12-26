import { encode as msgpackEncode, decode as msgpackDecode } from '@msgpack/msgpack';
import { HttpStatusFromError, JsonRpcErrorCodes, RpcError, RpcErrors } from './errors';

export type RpcId = string | number | null | undefined;

export type RpcRequestPayload = {
  id?: RpcId;
  method: string;
  params?: unknown;
};

export type RpcSuccessPayload = {
  jsonrpc: '2.0';
  id: RpcId;
  result: unknown;
};

export type RpcErrorPayload = {
  jsonrpc: '2.0';
  id: RpcId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
};

export type RpcPayload = RpcRequestPayload | RpcSuccessPayload | RpcErrorPayload;

export interface RpcCodec {
  contentType: string;
  encodeRequest(data: RpcRequestPayload): unknown;
  encodeResponse(id: RpcId, data: unknown): unknown;
  encodeError(id: RpcId, error: RpcError): unknown;
  decode?(data: unknown): RpcPayload;
}

const rpcErrorToJsonRpc = (error: RpcError): RpcErrorPayload['error'] => ({
  code: JsonRpcErrorCodes[error.error],
  message: error.message,
  ...(error.data !== undefined ? { data: error.data } : {})
});

export class JsonRpc implements RpcCodec {
  public readonly contentType = 'application/json';

  encodeRequest(data: RpcRequestPayload): string {
    return JSON.stringify({ jsonrpc: '2.0', ...data });
  }

  encodeResponse(id: RpcId, data: unknown): string {
    return JSON.stringify({ jsonrpc: '2.0', id, result: data });
  }

  encodeError(id: RpcId, error: RpcError): string {
    return JSON.stringify({ jsonrpc: '2.0', id, error: rpcErrorToJsonRpc(error) });
  }

  decode(data: unknown): RpcPayload {
    if (typeof data === 'string') return JSON.parse(data) as RpcPayload;

    if (Buffer.isBuffer(data)) {
      return JSON.parse(data.toString('utf-8')) as RpcPayload;
    }

    if (data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      if ('jsonrpc' in obj) return obj as RpcPayload;
      if ('data' in obj && obj.data !== data) {
        return this.decode(obj.data);
      }
    }

    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const text = Buffer.from(data as ArrayBufferLike).toString('utf-8');
      return JSON.parse(text) as RpcPayload;
    }

    throw new RpcError({ error: RpcErrors.PARSE_ERROR, message: 'Unsupported payload type for JSON codec' });
  }
}

export class MsgpackRpc implements RpcCodec {
  public readonly contentType = 'application/msgpack';

  encodeRequest(data: RpcRequestPayload): Uint8Array {
    return msgpackEncode({ jsonrpc: '2.0', ...data });
  }

  encodeResponse(id: RpcId, data: unknown): Uint8Array {
    return msgpackEncode({ jsonrpc: '2.0', id, result: data });
  }

  encodeError(id: RpcId, error: RpcError): Uint8Array {
    return msgpackEncode({ jsonrpc: '2.0', id, error: rpcErrorToJsonRpc(error) });
  }

  decode(data: unknown): RpcPayload {
    // Unwrap common container shapes first (e.g., ws MessageEvent)
    if (data && typeof data === 'object' && 'data' in (data as Record<string, unknown>)) {
      const inner = (data as Record<string, unknown>).data;
      if (inner !== undefined && inner !== data) {
        return this.decode(inner);
      }
    }

    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const view = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      return msgpackDecode(view) as RpcPayload;
    }

    if (typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer) {
      return msgpackDecode(new Uint8Array(data)) as RpcPayload;
    }

    if (Buffer.isBuffer(data)) {
      return msgpackDecode(data) as RpcPayload;
    }

    throw new RpcError({ error: RpcErrors.PARSE_ERROR, message: 'Unsupported payload type for msgpack codec' });
  }
}

export const mapErrorToHttpStatus = (error: RpcError): number => HttpStatusFromError[error.error] ?? 500;
