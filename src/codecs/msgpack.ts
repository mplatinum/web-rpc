import { encode as msgpackEncode, decode as msgpackDecode } from '@msgpack/msgpack';
import { RpcError, RpcErrors } from '../errors';
import { RpcCodec, RpcErrorPayload, RpcPayload, RpcRequestPayload, RpcId } from './types';
import { rpcErrorToJsonRpc, unwrapDataContainer, toUint8Array } from './utils';

export class MsgpackRpc implements RpcCodec {
  public readonly contentType = 'application/msgpack';

  encodeRequest(data: RpcRequestPayload): Uint8Array {
    if (typeof data.id === 'undefined') {
      return msgpackEncode([2, data.method, data.params ?? []]);
    }
    return msgpackEncode([0, data.id ?? null, data.method, data.params ?? []]);
  }

  encodeResponse(id: RpcId, data: unknown): Uint8Array {
    return msgpackEncode([1, id ?? null, null, data ?? null]);
  }

  encodeError(id: RpcId, error: RpcError): Uint8Array {
    return msgpackEncode([1, id ?? null, rpcErrorToJsonRpc(error), null]);
  }

  decode(data: unknown): RpcPayload {
    const unwrapped = unwrapDataContainer(data);
    if (unwrapped !== data) {
      return this.decode(unwrapped);
    }

    const bytes = toUint8Array(unwrapped);
    if (bytes) {
      return this.fromMsgpackFrame(msgpackDecode(bytes));
    }

    return this.fromMsgpackFrame(unwrapped);
  }

  private fromMsgpackFrame(decoded: unknown): RpcPayload {
    if (Array.isArray(decoded)) {
      const [type] = decoded;

      if (type === 0) {
        const [, id, method, params] = decoded;
        if (typeof method !== 'string') {
          throw new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Invalid msgpack-rpc request' });
        }
        return { id: id as RpcId, method, params };
      }

      if (type === 1) {
        const [, id, error, result] = decoded;
        if (error !== null && error !== undefined) {
          return { id: id as RpcId, error: error as RpcErrorPayload['error'] };
        }
        return { id: id as RpcId, result };
      }

      if (type === 2) {
        const [, method, params] = decoded;
        if (typeof method !== 'string') {
          throw new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Invalid msgpack-rpc notification' });
        }
        return { method, params };
      }
    }

    throw new RpcError({ error: RpcErrors.PARSE_ERROR, message: 'Unsupported payload type for msgpack codec' });
  }
}
