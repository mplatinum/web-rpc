import type { Request, Response } from 'express';
import { RpcCodec, RpcId, RpcPayload } from './codec';
import { RpcRouter, type RpcTransport } from './router';
import { RpcError, RpcErrors } from './errors';
import { mapErrorToHttpStatus } from './codec';
import type { RequestHandler } from 'express';

export type ExpressHandlerOptions = {
  router: RpcRouter<any>;
  createState: (req: Request) => unknown | Promise<unknown>;
  allowNotifications?: boolean;
  closeOnParseError?: boolean;
};

const isValidId = (id: unknown): id is RpcId =>
  typeof id === 'string' || typeof id === 'number' || id === null || id === undefined;

const buildParseError = (message: string) =>
  new RpcError({ error: RpcErrors.PARSE_ERROR, message });

export class ExpressHandler {
  private readonly router: RpcRouter<any>;
  private readonly createState: (req: Request) => unknown | Promise<unknown>;
  private readonly allowNotifications: boolean;
  private readonly codec: RpcCodec;

  constructor(options: ExpressHandlerOptions) {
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

    const body: unknown = await readBody(req);

    let payload: RpcPayload | undefined;
    try {
      payload = this.decodePayload(body);
    } catch (err) {
      this.sendError(res, buildParseError((err as Error).message || 'Invalid request body'), null);
      return;
    }

    if (!payload) {
      this.sendError(res, buildParseError('Body is required'), null);
      return;
    }

    const { id, method, params } = payload as Record<string, unknown>;

    if (!isValidId(id) || typeof method !== 'string') {
      this.sendError(res, new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Invalid request' }), null);
      return;
    }

    const isNotification = typeof id === 'undefined';
    if (isNotification && !this.allowNotifications) {
      this.sendError(res, new RpcError({ error: RpcErrors.INVALID_REQUEST, message: 'Notifications disabled' }), null);
      return;
    }

    let state: unknown;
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

      const encoded = this.codec.encodeResponse(id ?? null, result);
      res.type(this.codec.contentType).status(200).send(normalizeBody(encoded));
    } catch (err) {
      const rpcErr = err instanceof RpcError ? err : new RpcError({ error: RpcErrors.INTERNAL_ERROR, message: 'Internal error' });
      this.sendError(res, rpcErr, id ?? null);
    }
  };

  private sendError(res: Response, error: RpcError, id: RpcId): void {
    const status = mapErrorToHttpStatus(error);
    const encoded = this.codec.encodeError(id, error);
    res.type(this.codec.contentType).status(status).send(normalizeBody(encoded));
  }

  private decodePayload(body: unknown): RpcPayload | undefined {
    if (!body) return undefined;

    if (body && typeof body === 'object') {
      const obj = body as Record<string, unknown>;
      if ('method' in obj || 'result' in obj || 'error' in obj) {
        return obj as RpcPayload;
      }
    }

    if (!this.codec.decode) return undefined;
    return this.codec.decode(body);
  }
}

type ExpressAppLike = {
  post(path: string, ...handlers: RequestHandler[]): unknown;
};

export type ExpressTransportOptions<TState> = {
  path?: string;
  createState: (req: Request) => TState | Promise<TState>;
  allowNotifications?: boolean;
  closeOnParseError?: boolean;
};

export class ExpressTransport<TState = unknown> implements RpcTransport<TState, ExpressAppLike, ExpressHandler> {
  private readonly path: string;
  private readonly allowNotifications?: boolean;
  private readonly closeOnParseError?: boolean;
  private readonly createState: (req: Request) => TState | Promise<TState>;

  constructor(options: ExpressTransportOptions<TState>) {
    this.path = options.path ?? '/rpc';
    this.allowNotifications = options.allowNotifications;
    this.closeOnParseError = options.closeOnParseError;
    this.createState = options.createState;
  }

  newHandler(router: RpcRouter<TState>, app: ExpressAppLike): ExpressHandler {
    const handler = new ExpressHandler({
      router,
      createState: this.createState,
      allowNotifications: this.allowNotifications,
      closeOnParseError: this.closeOnParseError
    });

    app.post(this.path, handler.handler as RequestHandler);
    return handler;
  }
}

const readRawBody = (req: Request): Promise<Buffer | undefined> => {
  if (typeof req.on !== 'function') return Promise.resolve(undefined);

  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
    req.on('end', () => {
      if (!chunks.length) {
        resolve(undefined);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => resolve(undefined));
  });
};

const readBody = async (req: Request): Promise<unknown> => {
  if (typeof req.body !== 'undefined') return req.body;
  const contentType = (req.headers?.['content-type'] || '').toString().toLowerCase();
  const raw = await readRawBody(req);
  if (!raw) return undefined;
  if (contentType.startsWith('application/json')) {
    try {
      return JSON.parse(raw.toString('utf-8'));
    } catch {
      return raw;
    }
  }
  return raw;
};

const normalizeBody = (body: unknown): unknown => {
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  return body;
};
