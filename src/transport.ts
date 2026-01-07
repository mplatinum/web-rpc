import type { RpcCodec } from "./codec.js";

export type MessageHandler = (data: unknown) => void;
export type CloseHandler = (code?: number, reason?: string) => void;

export interface StatefulTransport {
  send(encoded: unknown): void | Promise<void>;
  onMessage(handler: MessageHandler): void;
  onClose(handler: CloseHandler): void;
  onError?(handler: (err: unknown) => void): void;
  close(code?: number, reason?: string): void;
}

export type TransportAdapterFactory<TState> = (
  createState: () => TState
) => StatefulTransport & { state: TState };

export type ServerCallOptions = {
  timeoutMs?: number;
  codec?: RpcCodec;
};

export type PendingServerCall = {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  timeout?: NodeJS.Timeout;
};
