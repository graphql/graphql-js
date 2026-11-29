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

  addValues(values: ReadonlyArray<unknown>): void {
    for (const value of values) {
      if (isPromiseLike(value)) {
        this.add(value);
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

  promiseAllTrackOnReject<T>(
    values: ReadonlyArray<PromiseLike<T> | T>,
  ): Promise<Array<T>> {
    const promise = Promise.all(values);
    promise.then(undefined, () => {
      this.addValues(values);
    });
    return promise;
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
