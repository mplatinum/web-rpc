export const createTimeout = (
  ms: number,
  reject: (err: unknown) => void
): NodeJS.Timeout =>
  setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);

export const normalizeToPromise = <T>(value: T | Promise<T>): Promise<T> =>
  value instanceof Promise ? value : Promise.resolve(value);
