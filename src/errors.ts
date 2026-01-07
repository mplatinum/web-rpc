export enum RpcErrors {
  PARSE_ERROR = "PARSE_ERROR",
  INVALID_REQUEST = "INVALID_REQUEST",
  METHOD_NOT_FOUND = "METHOD_NOT_FOUND",
  INVALID_PARAMS = "INVALID_PARAMS",
  INTERNAL_ERROR = "INTERNAL_ERROR",
  UNAUTHORIZED = "UNAUTHORIZED",
}

export const JsonRpcErrorCodes: Record<RpcErrors, number> = {
  [RpcErrors.PARSE_ERROR]: -32700,
  [RpcErrors.INVALID_REQUEST]: -32600,
  [RpcErrors.METHOD_NOT_FOUND]: -32601,
  [RpcErrors.INVALID_PARAMS]: -32602,
  [RpcErrors.INTERNAL_ERROR]: -32603,
  [RpcErrors.UNAUTHORIZED]: -32001,
};

export const HttpStatusFromError: Record<RpcErrors, number> = {
  [RpcErrors.PARSE_ERROR]: 400,
  [RpcErrors.INVALID_REQUEST]: 400,
  [RpcErrors.METHOD_NOT_FOUND]: 405,
  [RpcErrors.INVALID_PARAMS]: 422,
  [RpcErrors.INTERNAL_ERROR]: 500,
  [RpcErrors.UNAUTHORIZED]: 401,
};

export type RpcErrorInput = {
  error: RpcErrors;
  message: string;
  data?: unknown;
};

export class RpcError extends Error {
  public readonly error: RpcErrors;
  public readonly data?: unknown;

  constructor(input: RpcErrorInput) {
    super(input.message);
    this.name = "RpcError";
    this.error = input.error;
    this.data = input.data;
  }
}

export const isRpcError = (value: unknown): value is RpcError =>
  value instanceof RpcError ||
  (typeof value === "object" &&
    value !== null &&
    "error" in value &&
    Object.values(RpcErrors).includes(
      (value as { error: RpcErrors }).error as RpcErrors
    ) &&
    "message" in value);

export const toRpcError = (
  value: unknown,
  defaultMessage = "Unknown error"
): RpcError => {
  if (value instanceof RpcError) return value;

  if (isRpcError(value)) {
    const data = (value as { data?: unknown }).data;
    return new RpcError({
      error: (value as { error: RpcErrors }).error,
      message: (value as { message?: string }).message ?? defaultMessage,
      ...(data !== undefined ? { data } : {}),
    });
  }

  const message =
    value instanceof Error
      ? value.message
      : value === undefined
      ? defaultMessage
      : String(value);

  const input: RpcErrorInput = {
    error: RpcErrors.INTERNAL_ERROR,
    message,
  };

  if (!(value instanceof Error) && value !== undefined) {
    input.data = value;
  }

  return new RpcError(input);
};

export const jsonRpcCodeToError = (code: number): RpcErrors => {
  const match = Object.entries(JsonRpcErrorCodes).find(
    ([, value]) => value === code
  );
  return (match?.[0] as RpcErrors) ?? RpcErrors.INTERNAL_ERROR;
};

export const rpcErrorFromJsonRpc = (input: {
  code: number;
  message: string;
  data?: unknown;
}): RpcError =>
  new RpcError({
    error: jsonRpcCodeToError(input.code),
    message: input.message,
    data: input.data,
  });
