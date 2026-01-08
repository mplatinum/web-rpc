import {
  HttpStatusFromError,
  JsonRpcErrorCodes,
  RpcError,
  RpcErrors,
} from '../errors.js';
import { RpcErrorPayload } from './types.js';

const textDecoder =
  typeof TextDecoder !== 'undefined' ? new TextDecoder() : undefined;

export const unwrapDataContainer = (value: unknown): unknown => {
  if (value && typeof value === 'object') {
    const container = value as Record<string, unknown>;
    if ('data' in container && container.data !== value) {
      return container.data;
    }
  }
  return value;
};

export const toUint8Array = (value: unknown): Uint8Array | undefined => {
  if (value instanceof Uint8Array) {
    return value;
  }

  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }

  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  if (
    typeof SharedArrayBuffer !== 'undefined' &&
    value instanceof SharedArrayBuffer
  ) {
    return new Uint8Array(value);
  }

  return undefined;
};

export const utf8FromBytes = (bytes: Uint8Array): string => {
  if (textDecoder) {
    return textDecoder.decode(bytes);
  }

  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('utf-8');
  }

  throw new RpcError({
    error: RpcErrors.PARSE_ERROR,
    message: 'Unable to decode text payload',
  });
};

export const rpcErrorToJsonRpc = (
  error: RpcError
): RpcErrorPayload['error'] => ({
  code: JsonRpcErrorCodes[error.error],
  message: error.message,
  ...(error.data !== undefined ? { data: error.data } : {}),
});

export const mapErrorToHttpStatus = (error: RpcError): number =>
  HttpStatusFromError[error.error] ?? 500;
