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
