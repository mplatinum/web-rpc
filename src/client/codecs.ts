import { JsonRpc, MsgpackRpc, RpcCodec, RpcPayload } from '../codec';

export type BrowserCodec = RpcCodec & { decode: (data: unknown) => RpcPayload };

export { JsonRpc, MsgpackRpc };
