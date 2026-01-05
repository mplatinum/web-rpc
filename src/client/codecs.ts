import { JsonRpc, MsgpackRpc, RpcCodec, RpcPayload } from '../codec.js';

export type BrowserCodec = RpcCodec & { decode: (data: unknown) => RpcPayload };

export { JsonRpc, MsgpackRpc };
