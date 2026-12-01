import type { PromiseOrValue } from './PromiseOrValue.ts';

/** @internal */
export interface PromiseWithResolvers<T> {
  promise: Promise<T>;
  resolve: (value: PromiseOrValue<T>) => void;
  reject: (reason?: unknown) => void;
}

/**
 * Based on Promise.withResolvers proposal
 * https://github.com/tc39/proposal-promise-with-resolvers
 *
 * @internal
 */
export function promiseWithResolvers<T>(): PromiseWithResolvers<T> {
  // these are assigned synchronously within the Promise constructor
  let resolve!: (value: PromiseOrValue<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
