import { RpcError, RpcErrors } from "../errors.js";
import { RpcCodec, RpcPayload, RpcRequestPayload, RpcId } from "./types.js";
import {
  rpcErrorToJsonRpc,
  unwrapDataContainer,
  toUint8Array,
  utf8FromBytes,
} from "./utils.js";

export class JsonRpc implements RpcCodec {
  public readonly contentType = "application/json";

  async encodeRequest(data: RpcRequestPayload): Promise<string> {
    return JSON.stringify({ jsonrpc: "2.0", ...data });
  }

  async encodeResponse(id: RpcId, data: unknown): Promise<string> {
    return JSON.stringify({ jsonrpc: "2.0", id, result: data });
  }

  async encodeError(id: RpcId, error: RpcError): Promise<string> {
    return JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: rpcErrorToJsonRpc(error),
    });
  }

  async decode(data: unknown): Promise<RpcPayload> {
    const unwrapped = unwrapDataContainer(data);
    if (unwrapped !== data) {
      return this.decode(unwrapped);
    }

    if (typeof unwrapped === "string")
      return JSON.parse(unwrapped) as RpcPayload;

    if (unwrapped && typeof unwrapped === "object") {
      const obj = unwrapped as Record<string, unknown>;
      if ("jsonrpc" in obj) return obj as RpcPayload;
    }

    const bytes = toUint8Array(unwrapped);
    if (bytes) {
      return JSON.parse(utf8FromBytes(bytes)) as RpcPayload;
    }

    throw new RpcError({
      error: RpcErrors.PARSE_ERROR,
      message: "Unsupported payload type for JSON codec",
    });
  }
}
