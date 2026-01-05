import { RpcError } from '../errors.js';

export type RpcId = string | number | null | undefined;

export type RpcRequestPayload = {
  id?: RpcId;
  method: string;
  params?: unknown;
};

export type RpcSuccessPayload = {
  jsonrpc?: '2.0';
  id: RpcId;
  result: unknown;
};

export type RpcErrorPayload = {
  jsonrpc?: '2.0';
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
