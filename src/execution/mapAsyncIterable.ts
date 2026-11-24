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
  let closed = false;

  return withConcurrentAbruptClose(map(), close, (reason) =>
    close(true, reason),
  );

  async function* map(): AsyncGenerator<U, void, void> {
    try {
      while (true) {
        // eslint-disable-next-line no-await-in-loop
        const iteration = await iterator.next();
        if (iteration.done) {
          closed = true;
          return;
        }
        if (closed) {
          ignoreRejection(iteration.value);
          return;
        }
        yield mapFn(iteration.value);
      }
    } catch (error) {
      await close();
      throw error;
    }
  }

  async function close(throwing = false, reason?: unknown): Promise<void> {
    if (closed) {
      return;
    }
    closed = true;
    const thrown = throwing ? iterator.throw?.(reason) : undefined;
    if (thrown !== undefined) {
      const iteration = await thrown;
      if (iteration.done) {
        return;
      }
      // The source caught the error and yielded another event.
      ignoreRejection(iteration.value);
    }
    await returnIteratorCatchingErrors(iterator);
  }
}
