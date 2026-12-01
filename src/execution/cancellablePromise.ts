import { promiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';

/** @internal */
export interface CancellablePromise<T> {
  promise: Promise<T>;
  abort: (reason?: unknown) => void;
}

/** @internal */
export function withCancellation<T>(
  originalPromise: Promise<T>,
): CancellablePromise<T> {
  const { promise, resolve, reject } = promiseWithResolvers<T>();
  originalPromise.then(resolve, reject);
  return { promise, abort: reject };
}

/** @internal */
export function cancellablePromise<T>(
  promise: Promise<T>,
  abortSignal: AbortSignal,
): Promise<T> {
  const withAbort = withCancellation(promise);

  if (abortSignal.aborted) {
    withAbort.abort(abortSignal.reason);
    return withAbort.promise;
  }

  const onAbort = () => {
    abortSignal.removeEventListener('abort', onAbort);
    withAbort.abort(abortSignal.reason);
  };
  abortSignal.addEventListener('abort', onAbort);

  withAbort.promise.then(
    () => {
      abortSignal.removeEventListener('abort', onAbort);
    },
    () => {
      abortSignal.removeEventListener('abort', onAbort);
    },
  );

  return withAbort.promise;
}
