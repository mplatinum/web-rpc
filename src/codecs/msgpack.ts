import { RpcError, RpcErrors } from '../errors.js';
import { RpcCodec, RpcErrorPayload, RpcPayload, RpcRequestPayload, RpcId } from './types.js';
import { rpcErrorToJsonRpc, unwrapDataContainer, toUint8Array } from './utils.js';

type MsgpackModule = {
  encode: (value: unknown) => Uint8Array;
  decode: (value: unknown) => unknown;
};

let cachedMsgpack: MsgpackModule | null = null;

const missingMsgpackError = (err?: unknown): RpcError =>
  new RpcError({
    error: RpcErrors.INTERNAL_ERROR,
    message: 'Msgpack codec requires @msgpack/msgpack. Install it to use this codec.',
    data: err instanceof Error ? err.message : undefined
  });

try {
  cachedMsgpack = await import('@msgpack/msgpack') as MsgpackModule;
} catch {
}

const loadMsgpack = (): MsgpackModule => {
  if (cachedMsgpack) return cachedMsgpack;

  throw missingMsgpackError();
};

export class MsgpackRpc implements RpcCodec {
  public readonly contentType = 'application/msgpack';

  encodeRequest(data: RpcRequestPayload): Uint8Array {
    const { encode } = loadMsgpack();
    if (typeof data.id === 'undefined') {
      return encode([2, data.method, data.params ?? []]);
    }
    return encode([0, data.id ?? null, data.method, data.params ?? []]);
  }

  encodeResponse(id: RpcId, data: unknown): Uint8Array {
    const { encode } = loadMsgpack();
    return encode([1, id ?? null, null, data ?? null]);
  }

  encodeError(id: RpcId, error: RpcError): Uint8Array {
    const { encode } = loadMsgpack();
    return encode([1, id ?? null, rpcErrorToJsonRpc(error), null]);
  }

  decode(data: unknown): RpcPayload {
    const { decode } = loadMsgpack();
    const unwrapped = unwrapDataContainer(data);
    if (unwrapped !== data) {
      return this.decode(unwrapped);
    }

    const bytes = toUint8Array(unwrapped);
    if (bytes) {
      return this.fromMsgpackFrame(decode(bytes));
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