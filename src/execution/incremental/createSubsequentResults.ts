import { ignoreRejection } from '../../jsutils/ignoreRejection.ts';
import type { PromiseOrValue } from '../../jsutils/PromiseOrValue.ts';

import { mapAsyncIterable } from '../mapAsyncIterable.ts';
import { withConcurrentAbruptClose } from '../withConcurrentAbruptClose.ts';

/** @internal */
export function createSubsequentResults<T, U extends { hasNext: boolean }>(
  workQueue: {
    events: AsyncIterable<T>;
    abort: (reason: unknown) => PromiseOrValue<void>;
  },
  handleBatch: (batch: T) => U,
  onFinished: () => void,
  abortSignal: AbortSignal | undefined,
): AsyncGenerator<U, void, void> {
  let finished = false;
  const results = withConcurrentAbruptClose(
    mapAsyncIterable(workQueue.events, (batch) => {
      const result = handleBatch(batch);
      if (!result.hasNext) {
        finish();
      }
      return result;
    }),
    finish,
  );

  if (abortSignal?.aborted) {
    abort();
  } else {
    abortSignal?.addEventListener('abort', abort);
  }
  return results;

  function abort(): void {
    ignoreRejection(workQueue.abort(abortSignal?.reason));
    finish();
  }

  function finish(): void {
    if (finished) {
      return;
    }
    finished = true;
    abortSignal?.removeEventListener('abort', abort);
    onFinished();
  }
}
