import { FifoQueue } from '../../jsutils/FifoQueue.ts';
import { ignoreRejection } from '../../jsutils/ignoreRejection.ts';
import { isPromiseLike } from '../../jsutils/isPromise.ts';
import type { PromiseOrValue } from '../../jsutils/PromiseOrValue.ts';
import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';

import { withConcurrentAbruptClose } from '../withConcurrentAbruptClose.ts';

interface Rejected {
  status: 'rejected';
  reason: unknown;
}

type Settled<T> = { status: 'fulfilled'; value: T } | Rejected;

interface Abortable {
  abort: (reason?: unknown) => void;
}

interface ItemEntry<T> {
  abortable?: Abortable | undefined;
  settled?: Settled<T>;
}

interface BatchRequest<T> {
  resolve: (generator: Generator<T> | undefined) => void;
  reject: (reason: unknown) => void;
}

interface QueueExecutorOptions<T> {
  push: (
    item: PromiseLike<T> | T,
    abortable?: Abortable,
  ) => PromiseOrValue<void>;
  stop: (reason?: unknown) => PromiseOrValue<void>;
  onStop: (cleanup: (reason?: unknown) => PromiseOrValue<void>) => void;
  started: Promise<void>;
}

/**
 * A Queue is a lightweight async-generator primitive inspired by Brian Kim's
 * Repeater (https://repeater.js.org, https://github.com/repeaterjs/repeater).
 * The ergonomics are similar, but this implementation favors clarity over
 * performance and gives producers flexibility to remain lazy, become eager, or
 * live somewhere in between.
 *
 * The constructor takes an executor function and an optional `initialCapacity`.
 * Executors receive `{ push, stop, onStop, started }` and may return `void` or
 * a promise if they perform asynchronous setup. They call `push` whenever
 * another item is ready, call `stop` when no more values will be produced
 * (optionally supplying an error), register stop-time cleanup via `onStop`,
 * and await `started` when setup should run only after iteration begins.
 * Once stop is requested, `push` throws and the producer remains responsible
 * for handling any promise it tried to push.
 * Because `push`, `stop`, and `onStop` are plain functions, executors can
 * hoist them into outside scopes or pass them to helpers. If the executor
 * throws or its returned promise rejects, the queue propagates the failure
 * to the consumer.
 *
 * The `initialCapacity` argument (default `1`) governs backpressure. Capacity
 * is the maximum number of buffered items allowed before a push must wait.
 * When the backlog reaches capacity, `push` returns a promise that settles
 * once consumption releases space; otherwise it returns `undefined`. Setting
 * capacity to `1` yields a fully lazy queue (every push waits unless a prior
 * item has been consumed); higher capacities buffer that many items eagerly.
 * Capacity can be changed later via `setCapacity` and observed via
 * `getCapacity`.
 *
 * `subscribe(reducer)` returns an async generator whose batches feed a generator
 * of settled values into the reducer; whatever the reducer returns (other than
 * `undefined`) becomes the yielded value for that batch. Calling `return()` on
 * the subscription settles pending `next` calls thanks to `withConcurrent`,
 * providing direct abort semantics rather than leaving `next()` suspended.
 *
 * 'forEachBatch(reducer)` is a convenience method that subscribes with the
 * given reducer and runs it for each batch until the queue stops.
 *
 * Producers can stay lazy by awaiting `started`, using zero capacity, and
 * awaiting each `push`. Skipping those waits while raising capacity makes the
 * queue eager up to its configured limit. The `isStopped()` helper exposes
 * whether the queue has fully stopped, which can be useful when the reducer
 * function actually performs external work and wants to bail early without
 * awaiting another `next`.
 *
 * @internal
 */
export class Queue<T> {
  private _capacity: number;
  private _waiters: Array<() => void> = [];
  private _entries = new FifoQueue<ItemEntry<T>>();
  private _stopOutcome: 'stop' | Rejected | undefined;
  private _isStopped = false;
  private _stopRequested = false;
  private _stopCleanupCallbacks: Array<
    (reason?: unknown) => PromiseOrValue<void>
  > = [];
  private _stopCompletion: Promise<void> | undefined;
  private _batchRequests = new Set<BatchRequest<T>>();

  private _resolveStarted: () => void;

  constructor(
    executor: ({
      push,
      stop,
      onStop,
      started,
    }: QueueExecutorOptions<T>) => PromiseOrValue<void>,
    initialCapacity = 1,
  ) {
    this._capacity = this._normalizeCapacity(initialCapacity);

    const { promise: started, resolve: resolveStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();

    this._resolveStarted = resolveStarted;

    try {
      const result = executor({
        push: this._push.bind(this),
        stop: (reason) =>
          this._stop(reason === undefined ? undefined : { reason }),
        onStop: this._onStop.bind(this),
        started,
      });
      if (isPromiseLike(result)) {
        result.then(undefined, (reason: unknown) => this._stop({ reason }));
      }
    } catch (reason) {
      ignoreRejection(this._stop({ reason }));
    }
  }

  subscribe<U>(
    reducer: (
      generator: Generator<T, void, void>,
    ) => PromiseOrValue<U | undefined> = (generator) =>
      Array.from(generator) as U,
  ): AsyncGenerator<U, void, void> {
    const generator = this._iteratorLoop(reducer);
    return withConcurrentAbruptClose(
      generator,
      () => this.cancel(),
      this.abort.bind(this),
    );
  }

  cancel(): PromiseOrValue<void> {
    return this._terminate(undefined, () => {
      this._isStopped = true;
      this._batchRequests.forEach((request) => request.resolve(undefined));
      this._batchRequests.clear();
    });
  }

  abort(reason?: unknown): PromiseOrValue<void> {
    return this._terminate(reason, () => {
      this._isStopped = true;
      if (this._batchRequests.size) {
        this._rejectBatchRequests(reason);
        return;
      }
      // save rejection for later batch requests
      this._stopOutcome = { status: 'rejected', reason };
    });
  }

  async forEachBatch(
    reducer: (generator: Generator<T, void, void>) => PromiseOrValue<void>,
  ): Promise<void> {
    const sub = this.subscribe(async (generator) => {
      const { promise: drained, resolve } =
        // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
        promiseWithResolvers<void>();

      const wrappedBatch = (function* wrapper(): Generator<T> {
        try {
          yield* generator;
        } finally {
          resolve();
        }
      })();

      await Promise.all([reducer(wrappedBatch), drained]);
    });

    // Empty loop body is intentionally used to drain the subscription.
    /* node:coverage ignore next 3 */
    for await (const _ of sub) {
      // intentionally empty
    }
  }

  setCapacity(nextCapacity: number): void {
    this._capacity = this._normalizeCapacity(nextCapacity);
    this._flush();
  }

  getCapacity(): number {
    return this._capacity;
  }

  isStopped(): boolean {
    return this._isStopped;
  }

  private _normalizeCapacity(capacity: number): number {
    return Math.max(1, Math.floor(capacity));
  }

  private _flush(): void {
    if (this._waiters.length > 0 && this._entries.length < this._capacity) {
      for (const resolve of this._waiters) {
        resolve();
      }
      this._waiters = [];
    }
  }

  private _reserve(): PromiseOrValue<void> {
    if (this._entries.length + 1 < this._capacity) {
      return undefined;
    }
    // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
    const { promise, resolve } = promiseWithResolvers<void>();
    this._waiters.push(resolve);
    return promise;
  }

  private _onStop(cleanup: (reason?: unknown) => PromiseOrValue<void>): void {
    if (this._stopRequested) {
      throw new Error(
        'Cannot register onStop cleanup after stop has been requested.',
      );
    }
    this._stopCleanupCallbacks.push(cleanup);
  }

  private _runStopCleanup(
    reason: unknown,
    afterCleanup: () => void,
  ): PromiseOrValue<void> {
    const cleanupPromises: Array<Promise<void>> = [];
    for (const cleanup of this._stopCleanupCallbacks) {
      try {
        const result = cleanup(reason);
        if (isPromiseLike(result)) {
          cleanupPromises.push(result);
        }
      } catch {
        // Ignore cleanup errors.
      }
    }
    if (cleanupPromises.length > 0) {
      this._stopCompletion = Promise.allSettled(cleanupPromises)
        .then(afterCleanup)
        // Let pending pulls settle before callers resume from stop().
        .then(() => undefined);
      return this._stopCompletion;
    }
    afterCleanup();
  }

  private async *_iteratorLoop<U>(
    reducer: (
      generator: Generator<T, void, void>,
    ) => PromiseOrValue<U | undefined>,
  ): AsyncGenerator<U, void, void> {
    this._resolveStarted();
    let nextBatch: Generator<T> | undefined;
    try {
      // eslint-disable-next-line no-await-in-loop
      while ((nextBatch = await this._waitForNextBatch())) {
        let reduced = reducer(nextBatch);
        if (isPromiseLike(reduced)) {
          // eslint-disable-next-line no-await-in-loop
          reduced = await reduced;
        }
        if (reduced === undefined) {
          continue;
        }
        yield reduced;
      }
    } catch (error) {
      if (!this._isStopped) {
        await this._fail(error);
      }
      throw error;
    }
  }

  private _waitForNextBatch(): Promise<Generator<T> | undefined> {
    const { promise, resolve, reject } = promiseWithResolvers<
      Generator<T> | undefined
    >();
    this._batchRequests.add({ resolve, reject });
    this._deliverBatchIfReady();
    return promise;
  }

  private _push(
    item: PromiseLike<T> | T,
    abortable?: Abortable,
  ): PromiseOrValue<void> {
    if (this._stopRequested) {
      throw new Error('Cannot push after stop has been requested.');
    }
    const maybePushPromise = this._reserve();
    if (isPromiseLike(item)) {
      const entry: ItemEntry<T> = { abortable };
      this._entries.push(entry);
      item.then(
        (resolved) => {
          entry.settled = { status: 'fulfilled', value: resolved };
          this._deliverBatchIfReady();
        },
        (reason: unknown) => {
          entry.settled = { status: 'rejected', reason };
          this._deliverBatchIfReady();
        },
      );
    } else {
      this._entries.push({
        abortable,
        settled: { status: 'fulfilled', value: item },
      });
      this._deliverBatchIfReady();
    }
    return maybePushPromise;
  }

  private _terminate(
    reason: unknown,
    afterCleanup: () => void,
  ): PromiseOrValue<void> {
    if (this._stopRequested) {
      if (this._entries.length > 0) {
        this._discardEntries(reason);
        this._deliverBatchIfReady();
      }
      return this._stopCompletion;
    }
    this._stopRequested = true;
    this._discardEntries(reason);
    return this._runStopCleanup(reason, afterCleanup);
  }

  private _discardEntries(reason: unknown): void {
    const entries = this._entries;
    this._entries = new FifoQueue();
    this._flush();
    let entry: ItemEntry<T> | undefined;
    while ((entry = entries.shift()) !== undefined) {
      try {
        entry.abortable?.abort(reason);
      } catch {
        // Ignore cleanup errors, as with onStop callbacks.
      }
    }
  }

  private _stop(failure?: { reason: unknown }): PromiseOrValue<void> {
    if (this._stopRequested) {
      return this._stopCompletion;
    }
    this._stopRequested = true;
    const stopCompletion = this._runStopCleanup(failure?.reason, () => {
      // A queued item may have already failed during cleanup.
      if (this._isStopped) {
        return;
      }
      if (failure !== undefined) {
        this._stopOutcome = { status: 'rejected', reason: failure.reason };
      } else if (this._entries.length === 0) {
        this._isStopped = true;
      } else {
        this._stopOutcome = 'stop';
      }
      this._deliverBatchIfReady();
    });

    ignoreRejection(stopCompletion);
    return stopCompletion;
  }

  private _deliverBatchIfReady(): void {
    if (!this._batchRequests.size) {
      return;
    }
    const settled = this._peekSettled();
    const requests = this._batchRequests;
    if (settled !== undefined) {
      if (settled.status === 'fulfilled') {
        this._batchRequests = new Set();
        requests.forEach((request) => request.resolve(this._drainBatch()));
        return;
      }
      ignoreRejection(this._fail(settled.reason));
    } else if (this._isStopped) {
      this._batchRequests = new Set();
      requests.forEach((request) => request.resolve(undefined));
    }
  }

  private _fail(reason: unknown): PromiseOrValue<void> {
    if (!this._stopRequested) {
      return this.abort(reason);
    }
    this._isStopped = true;
    this._stopOutcome = undefined;
    this._discardEntries(reason);
    this._rejectBatchRequests(reason);
  }

  private _rejectBatchRequests(reason: unknown): void {
    this._batchRequests.forEach((request) => request.reject(reason));
    this._batchRequests.clear();
  }

  private *_drainBatch(): Generator<T> {
    while (true) {
      const settled = this._peekSettled();
      if (settled?.status !== 'fulfilled') {
        return;
      }
      this._entries.shift();
      this._flush();
      yield settled.value;
    }
  }

  private _peekSettled(): Settled<T> | undefined {
    const item = this._entries.peek();
    if (item !== undefined) {
      return item.settled;
    }
    if (this._stopOutcome === 'stop') {
      this._isStopped = true;
      return;
    }
    return this._stopOutcome;
  }
}
