import { Request, Response } from 'express';
import { RpcCodec, RpcId } from './codec';
import { RpcRouter } from './router';
import { RpcError, RpcErrors } from './errors';
import { mapErrorToHttpStatus } from './codec';

export type ExpressHandlerOptions<TState> = {
  router: RpcRouter<TState>;
  createState: (req: Request) => TState | Promise<TState>;
  allowNotifications?: boolean;
  closeOnParseError?: boolean;
};

const isValidId = (id: unknown): id is RpcId =>
  typeof id === 'string' || typeof id === 'number' || id === null || id === undefined;

const buildParseError = (message: string) =>
  new RpcError({ error: RpcErrors.PARSE_ERROR, message });

export class ExpressHandler<TState> {
  private readonly router: RpcRouter<TState>;
  private readonly createState: (req: Request) => TState | Promise<TState>;
  private readonly allowNotifications: boolean;
  private readonly codec: RpcCodec;

  constructor(options: ExpressHandlerOptions<TState>) {
    this.router = options.router;
    this.createState = options.createState;
    this.allowNotifications = options.allowNotifications ?? true;
    this.codec = options.router.codec;
  }

  handler = async (req: Request, res: Response): Promise<void> => {
    if (req.method !== 'POST') {
      const err = new RpcError({ error: RpcErrors.METHOD_NOT_FOUND, message: 'Method not allowed' });
      res.status(mapErrorToHttpStatus(err)).type(this.codec.contentType).send(this.codec.encodeError(null, err));
      return;
    }

    if (!req.body) {
      this.sendError(res, buildParseError('Body is required'), null);
      return;
    }

    const { id, method, params } = req.body as Record<string, unknown>;

    if (!isValidId(id) || typeof method !== 'string') {
      this.sendError(res, new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Invalid request' }), null);
      return;
    }

    const isNotification = typeof id === 'undefined';
    if (isNotification && !this.allowNotifications) {
      this.sendError(res, new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Notifications disabled' }), null);
      return;
    }

    let state: TState;
    try {
      state = await this.createState(req);
    } catch (err) {
      const wrapped =
        err instanceof RpcError
          ? err
          : new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Failed to create state' });
      this.sendError(res, wrapped, id ?? null);
      return;
    }

    try {
      const result = await this.router.call(method, state, params);
      if (isNotification) {
        res.status(204).end();
        return;
      }

      res.type(this.codec.contentType).status(200).send(this.codec.encodeResponse(id ?? null, result));
    } catch (err) {
      const rpcErr = err instanceof RpcError ? err : new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Internal error' });
      this.sendError(res, rpcErr, id ?? null);
    }
  };

  private sendError(res: Response, error: RpcError, id: RpcId): void {
    const status = mapErrorToHttpStatus(error);
    res.type(this.codec.contentType).status(status).send(this.codec.encodeError(id, error));
  }
}
