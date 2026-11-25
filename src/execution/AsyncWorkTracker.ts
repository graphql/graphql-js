import { isObjectLike } from '../jsutils/isObjectLike.ts';
import { isPromiseLike } from '../jsutils/isPromise.ts';
import type { PromiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';
import { promiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';

/** @internal */
export class AsyncWorkTracker {
  pendingAsyncWorkCount = 0;
  idle: PromiseWithResolvers<undefined> | undefined;

  add(promiseLike: PromiseLike<unknown>): void {
    promiseLike.then(this.release, this.release);
    ++this.pendingAsyncWorkCount;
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

  /**
   * Drain a sync iterator after abrupt completion so later promise rejections
   * can be observed before they become unhandled.
   *
   * @internal
   */
  collectIteratorPromises(iterator: Iterator<unknown>): void {
    const promises = [];
    try {
      while (true) {
        const iteration = iterator.next();
        if (iteration.done) {
          break;
        }
        if (isPromiseLike(iteration.value)) {
          promises.push(iteration.value);
        }
      }
    } catch {
      // Keep the promises yielded before the iterator failed.
    }
    this.addValues(promises);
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
