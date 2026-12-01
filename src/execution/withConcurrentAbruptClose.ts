import { ignoreRejection } from '../jsutils/ignoreRejection.ts';
import { isPromiseLike } from '../jsutils/isPromise.ts';
import type { PromiseOrValue } from '../jsutils/PromiseOrValue.ts';
import { promiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';

/* node:coverage ignore next 2 */
const asyncDispose: typeof Symbol.asyncDispose =
  Symbol.asyncDispose ?? Symbol.for('Symbol.asyncDispose');

/**
 * Given an AsyncGenerator and provided functions, return an AsyncGenerator
 * which calls the given functions when the generator is abruptly closed,
 * calling the functions immediately even if the generator is paused.
 *
 * This is useful for allowing return and throw to trigger logic even if the
 * generator is paused on a pending await within a `next()` call (including
 * if that logic can cause that hanging `next()` call to return early).
 *
 * Errors from the provided functions are ignored.
 *
 * @internal
 */
export function withConcurrentAbruptClose<T>(
  generator: AsyncGenerator<T, void, void>,
  beforeReturn: () => PromiseOrValue<void>,
  beforeThrow: (error?: unknown) => PromiseOrValue<void> = beforeReturn,
): AsyncGenerator<T, void, void> {
  let completed = false;
  let cleanup: Promise<void> | undefined;

  const runAbruptCloseFn = (fn: () => PromiseOrValue<void>) => {
    if (completed || cleanup) {
      return cleanup;
    }
    const { promise, resolve } = promiseWithResolvers<unknown>();
    // The first caller awaits promise. A reentrant close waits one reaction
    // longer so it reaches the generator second.
    cleanup = promise.then(() => undefined);
    resolve(ignoreErrors(fn));
    return promise;
  };

  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    next() {
      const result = cleanup
        ? cleanup.then(() => generator.next())
        : generator.next();
      ignoreRejection(
        result.then((iteration) => {
          if (iteration.done) {
            completed = true;
          }
        }),
      );
      return result;
    },
    async return() {
      await runAbruptCloseFn(beforeReturn);
      return generator.return();
    },
    async throw(error?: unknown) {
      await runAbruptCloseFn(() => beforeThrow(error));
      return generator.throw(error);
    },
    async [asyncDispose]() {
      await runAbruptCloseFn(beforeReturn);
      if (typeof generator[asyncDispose] === 'function') {
        await generator[asyncDispose]();
      } else {
        await generator.return();
      }
    },
  };
}

function ignoreErrors(
  fn: () => PromiseOrValue<unknown>,
): PromiseOrValue<unknown> {
  try {
    const result = fn();
    if (isPromiseLike(result)) {
      return result.then(undefined, () => {
        // ignore error
      });
    }
  } catch {
    // ignore error
  }
}
