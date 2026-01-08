import { JsonRpc, MsgpackRpc, RpcCodec, RpcPayload } from '../codec.js';

export type BrowserCodec = RpcCodec & {
  decode: (data: unknown) => Promise<RpcPayload>;
};

export { JsonRpc, MsgpackRpc };
