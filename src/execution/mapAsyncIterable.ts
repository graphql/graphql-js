import { ignoreRejection } from '../jsutils/ignoreRejection.ts';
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

  let started = false;

  return withConcurrentAbruptClose(map(), close, (reason) =>
    close(true, reason),
  );

  async function* map(): AsyncGenerator<U, void, void> {
    started = true;
    for await (const value of iterable) {
      yield mapFn(value);
    }
  }

  async function close(throwing = false, reason?: unknown): Promise<void> {
    const thrown = throwing ? iterator.throw?.(reason) : undefined;
    if (thrown !== undefined) {
      const iteration = await thrown;
      if (iteration.done) {
        return;
      }
      ignoreRejection(iteration.value);
      // An active for-await loop closes the iterator when the error leaves it.
      if (started) {
        return;
      }
    }
    await returnIteratorCatchingErrors(iterator);
  }
}
