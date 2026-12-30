import { isAsyncIterable } from '../jsutils/isAsyncIterable.ts';
import { isIterableObject } from '../jsutils/isIterableObject.ts';
import { isObjectLike } from '../jsutils/isObjectLike.ts';
import { isPromiseLike } from '../jsutils/isPromise.ts';
import type { PromiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';
import { promiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';

import type { GraphQLOutputType } from '../type/definition.ts';
import { getNullableType, isListType } from '../type/definition.ts';

import { BufferedStreamItems } from './BufferedStreamItems.ts';
import { returnIteratorCatchingErrors } from './returnIteratorCatchingErrors.ts';

/** @internal */
export class AsyncWorkTracker {
  pendingAsyncWorkCount = 0;
  idle: PromiseWithResolvers<undefined> | undefined;

  add(promiseLike: PromiseLike<unknown>): void {
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        this.release();
      }
    };
    ++this.pendingAsyncWorkCount;
    try {
      promiseLike.then(release, release);
    } catch (error) {
      release();
      throw error;
    }
  }

  addValues(values: Iterable<unknown>): void {
    for (const value of values) {
      try {
        if (isPromiseLike(value)) {
          this.add(value);
        }
      } catch {
        // Continue registering the remaining work when one value cannot be tracked.
      }
    }
  }

  // A callback can cancel execution before it finishes registering its promises.
  run<T>(fn: () => T): T {
    const release = this.retain();
    try {
      return fn();
    } finally {
      release();
    }
  }

  // Keep the tracker pending until the returned callback is called once.
  retain(): () => void {
    ++this.pendingAsyncWorkCount;
    return this.release;
  }

  wait(): Promise<void> | void {
    // wait can complete synchronously when there is no tracked async work,
    // which allows synchronous execution paths to remain synchronous.
    if (this.pendingAsyncWorkCount === 0) {
      return;
    }
    return this.waitForPendingAsyncWork();
  }

  // Resolver inputs can change before rejection cleanup runs.
  promiseAll<T>(values: ReadonlyArray<PromiseLike<T> | T>): Promise<Array<T>> {
    const pending: Array<unknown> = [];
    return this.promiseAllTrackOnReject(
      collectInputs(values, pending),
      pending,
    );
  }

  // Executor-owned arrays can be read directly on rejection.
  promiseAllTrackOnReject<T>(
    values: Iterable<PromiseLike<T> | T>,
    trackOnReject: Iterable<unknown> = values,
  ): Promise<Array<T>> {
    const promise = Promise.all(values);
    promise.catch(() => this.addValues(trackOnReject));
    return promise;
  }

  // Follow the declared list type without running field resolvers.
  collectListValue(value: unknown, type: GraphQLOutputType): void {
    try {
      const nullable = getNullableType(type);
      if (isPromiseLike(value)) {
        this.add(
          isListType(nullable)
            ? Promise.resolve(value).then((items) =>
                discardList(items, nullable.ofType, this),
              )
            : value,
        );
      } else if (isListType(nullable)) {
        discardList(value, nullable.ofType, this);
      }
    } catch {
      // Inspection must preserve the error reported by execution.
    }
  }

  /**
   * Observe promises yielded by the rest of a synchronous iterator.
   * @internal
   */
  collectIteratorPromises(
    iterator: Iterator<unknown>,
    itemType: GraphQLOutputType,
  ): void {
    // A stream buffer already observed its promises and owns its unread rows.
    if (iterator instanceof BufferedStreamItems) {
      iterator.return();
      return;
    }
    try {
      while (true) {
        const iteration = iterator.next();
        if (iteration.done) {
          return;
        }
        this.collectListValue(iteration.value, itemType);
      }
    } catch {
      this.closeIterator(iterator);
    }
  }

  closeIterator(iterator: Iterator<unknown> | AsyncIterator<unknown>): void {
    this.add(returnIteratorCatchingErrors(iterator));
  }

  release = (): void => {
    if (--this.pendingAsyncWorkCount === 0 && this.idle) {
      this.idle.resolve(undefined);
      this.idle = undefined;
    }
  };

  private async waitForPendingAsyncWork(): Promise<void> {
    while (this.pendingAsyncWorkCount > 0) {
      // eslint-disable-next-line no-await-in-loop
      await (this.idle ??= promiseWithResolvers<undefined>()).promise;
    }
  }
}

function discardList(
  items: unknown,
  itemType: GraphQLOutputType,
  tracker: AsyncWorkTracker,
): void {
  if (isAsyncIterable(items)) {
    tracker.closeIterator(items[Symbol.asyncIterator]());
  } else if (isIterableObject(items)) {
    tracker.collectIteratorPromises(items[Symbol.iterator](), itemType);
  }
}

function* collectInputs<T>(
  values: ReadonlyArray<PromiseLike<T> | T>,
  pending: Array<unknown>,
) {
  for (const value of values) {
    if (isObjectLike(value) || typeof value === 'function') {
      pending.push(value);
    }
    yield value;
  }
}
