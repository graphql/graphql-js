import type { PromiseOrValue } from '../jsutils/PromiseOrValue.ts';

import { returnIteratorCatchingErrors } from './returnIteratorCatchingErrors.ts';
import { withConcurrentAbruptClose } from './withConcurrentAbruptClose.ts';

/**
 * Given an AsyncIterable and a callback function, return an AsyncIterator
 * which produces values mapped via calling the callback function.
 *
 * @internal
 */
export function mapAsyncIterable<T, U>(
  iterable: AsyncGenerator<T> | AsyncIterable<T>,
  mapFn: (value: T) => PromiseOrValue<U>,
): AsyncGenerator<U, void, void> {
  const iterator = iterable[Symbol.asyncIterator]();

  return withConcurrentAbruptClose(map(), close, (reason) =>
    close(true, reason),
  );

  async function* map(): AsyncGenerator<U, void, void> {
    for await (const value of iterable) {
      yield mapFn(value);
    }
  }

  async function close(throwing = false, reason?: unknown): Promise<void> {
    const thrown = throwing ? iterator.throw?.(reason) : undefined;
    await (thrown ?? returnIteratorCatchingErrors(iterator));
  }
}
