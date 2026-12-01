import { isPromiseLike } from '../../jsutils/isPromise.ts';
import type { PromiseOrValue } from '../../jsutils/PromiseOrValue.ts';
type MaybePromise<T> =
  | {
      status: 'fulfilled';
      value: T;
    }
  | {
      status: 'pending';
      promise: Promise<T>;
    }
  | {
      status: 'rejected';
      reason: unknown;
    };
/** @internal * */
export class Computation<T> {
  private _fn: () => PromiseOrValue<T>;
  private _onAbort: ((reason?: unknown) => PromiseOrValue<void>) | undefined;
  private _maybePromise?: MaybePromise<T>;
  private _started = false;
  constructor(
    fn: () => PromiseOrValue<T>,
    onAbort?: (reason?: unknown) => PromiseOrValue<void>,
  ) {
    this._fn = fn;
    this._onAbort = onAbort;
  }
  prime(): MaybePromise<T> {
    if (this._maybePromise) {
      return this._maybePromise;
    }
    this._started = true;
    try {
      const result = this._fn();
      if (isPromiseLike(result)) {
        result.then(
          (value) => this._setResult({ status: 'fulfilled', value }),
          (reason: unknown) => this._setResult({ status: 'rejected', reason }),
        );
        return this._setResult({ status: 'pending', promise: result });
      }
      return this._setResult({ status: 'fulfilled', value: result });
    } catch (reason: unknown) {
      return this._setResult({ status: 'rejected', reason });
    }
  }
  result(): PromiseOrValue<T> {
    const maybePromise = this.prime();
    switch (maybePromise.status) {
      case 'fulfilled':
        return maybePromise.value;
      case 'rejected':
        throw maybePromise.reason;
      case 'pending': {
        return maybePromise.promise;
      }
    }
  }
  abort(reason?: unknown): PromiseOrValue<void> {
    const status = this._maybePromise?.status;
    if (status === 'rejected') {
      return;
    }
    // Discarding a fulfilled result runs cleanup and preserves its value.
    if (status !== 'fulfilled') {
      this._maybePromise = { status: 'rejected', reason };
    }
    if (this._started) {
      const onAbort = this._onAbort;
      this._onAbort = undefined;
      return onAbort?.(reason);
    }
  }
  private _setResult(result: MaybePromise<T>): MaybePromise<T> {
    // The resolver can abort the computation before returning or settling.
    if (this._maybePromise?.status === 'rejected') {
      return this._maybePromise;
    }
    this._maybePromise = result;
    return result;
  }
}
