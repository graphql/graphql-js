import { describe, it } from 'node:test';

import { expect } from 'chai';

import { expectEqualPromisesOrValues } from '../../../__testUtils__/expectEqualPromisesOrValues.ts';
import { expectPromise } from '../../../__testUtils__/expectPromise.ts';
import { resolveOnNextTick } from '../../../__testUtils__/resolveOnNextTick.ts';
import { spyOnMethod } from '../../../__testUtils__/spyOn.ts';

import { invariant } from '../../../jsutils/invariant.ts';
import { isPromise } from '../../../jsutils/isPromise.ts';
import type { PromiseOrValue } from '../../../jsutils/PromiseOrValue.ts';
import { promiseWithResolvers } from '../../../jsutils/promiseWithResolvers.ts';

import { Queue } from '../Queue.ts';

interface StopCleanupFixture {
  stop: (reason?: unknown) => PromiseOrValue<void>;
  queue: Queue<number>;
  cleanupCalls: () => number;
  resolveCleanup: () => void;
  nextPromise: Promise<unknown>;
}

function createQueueWithOnStopCallback(): StopCleanupFixture {
  let stop!: (reason?: unknown) => PromiseOrValue<void>;
  let cleanupCallsCount = 0;
  const { promise: cleanup, resolve: resolveCleanup } =
    // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
    promiseWithResolvers<void>();
  const queue = new Queue<number>(({ onStop, stop: savedStop }) => {
    stop = savedStop;
    onStop(() => {
      cleanupCallsCount += 1;
      return cleanup;
    });
  });

  return {
    stop,
    queue,
    cleanupCalls: () => cleanupCallsCount,
    resolveCleanup,
    nextPromise: queue.subscribe().next(),
  };
}

async function expectSingleStop(
  fixture: StopCleanupFixture,
  requestStops: ReadonlyArray<() => PromiseOrValue<void>>,
): Promise<unknown> {
  const { cleanupCalls, resolveCleanup, nextPromise } = fixture;
  let nextSettled = false;
  nextPromise.then(
    () => {
      nextSettled = true;
    },
    () => {
      nextSettled = true;
    },
  );
  const stopPromises = requestStops.map((requestStop) => {
    const result = requestStop();
    expect(isPromise(result)).to.equal(true);
    invariant(isPromise(result));
    return result;
  });
  const [firstPromise, ...otherPromises] = stopPromises;
  for (const promise of otherPromises) {
    expect(promise).to.equal(firstPromise);
  }
  expect(cleanupCalls()).to.equal(1);
  let firstPromiseResolved = false;
  firstPromise.then(() => {
    firstPromiseResolved = true;
  });
  await resolveOnNextTick();
  expect(firstPromiseResolved).to.equal(false);
  expect(nextSettled).to.equal(false);
  resolveCleanup();
  await firstPromise;
  expect(firstPromiseResolved).to.equal(true);
  expect(nextSettled).to.equal(true);
  return nextPromise;
}

const createStopRequestVariants: ReadonlyArray<
  (
    stop: (reason?: unknown) => PromiseOrValue<void>,
    queue: Queue<number>,
  ) => () => PromiseOrValue<void>
> = [
  (stop) => () => stop(),
  (stop) => () => stop(new Error('ignored stop')),
  (_stop, queue) => () => queue.cancel(),
  (_stop, queue) => () => queue.abort(new Error('ignored abort')),
];

describe('Queue', () => {
  it('should yield sync items pushed synchronously', async () => {
    const sub = new Queue(({ push }) => {
      push(1);
      push(2);
      push(3);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3],
    });
  });

  it('should yield sync items pushed after initial delay', async () => {
    const sub = new Queue(async ({ push }) => {
      await resolveOnNextTick();
      push(1);
      push(2);
      push(3);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3],
    });
  });

  it('should yield sync items pushed prior to and after delay', async () => {
    const sub = new Queue(async ({ push }) => {
      push(1);
      push(2);
      push(3);
      await resolveOnNextTick();
      push(4);
      push(5);
      push(6);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3, 4, 5, 6],
    });
  });

  it('should yield sync items pushed prior to and after macro-task boundary', async () => {
    const sub = new Queue(async ({ push }) => {
      push(1);
      push(2);
      push(3);
      // awaiting macro-task delay
      await new Promise((r) => {
        setTimeout(r);
      });
      push(4);
      push(5);
      push(6);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3],
    });
    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [4, 5, 6],
    });
  });

  it('should yield multiple batches of sync items', async () => {
    const sub = new Queue(async ({ push }) => {
      for (let i = 1; i <= 28; i += 3) {
        // eslint-disable-next-line no-await-in-loop
        await resolveOnNextTick();
        push(i);
        push(i + 1);
        push(i + 2);
      }
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1, 2, 3] });
    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [4, 5, 6, 7, 8, 9, 10, 11, 12],
    });
    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [13, 14, 15, 16, 17, 18, 19, 20, 21],
    });
    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [22, 23, 24, 25, 26, 27, 28, 29, 30],
    });
  });

  it('should allow the executor to indicate completion', async () => {
    const sub = new Queue(({ push, stop }) => {
      push(1);
      stop();
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });
    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('returns stopped state synchronously when completed before push', () => {
    let stop!: (reason?: unknown) => PromiseOrValue<void>;
    const queue = new Queue(({ stop: savedStop }) => {
      stop = savedStop;
    });

    expect(queue.isStopped()).to.equal(false);
    stop();
    expect(queue.isStopped()).to.equal(true);
  });

  it('reports stopped after flushing remaining work', async () => {
    const queue = new Queue(({ push, stop }) => {
      push(1);
      stop();
    });
    const sub = queue.subscribe();

    expect(queue.isStopped()).to.equal(false);
    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });
    expect(queue.isStopped()).to.equal(true);
  });

  it('should allow the executor to indicate completion prior to any push calls', async () => {
    const sub = new Queue(({ stop }) => {
      stop();
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('throws on a late push while buffered items can still be read', async () => {
    const item = Promise.resolve(2);
    const then = spyOnMethod(item, 'then');
    let pushItem!: () => PromiseOrValue<void>;
    const queue = new Queue<number>(({ push, stop }) => {
      pushItem = () => push(item);
      push(1);
      stop();
    });

    expect(queue.isStopped()).to.equal(false);
    expect(pushItem).to.throw('Cannot push after stop has been requested.');
    expect(then.callCount).to.equal(0);
    const sub = queue.subscribe();
    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });
    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('onStop fires with stop()', async () => {
    const fixture = createQueueWithOnStopCallback();
    const { stop } = fixture;

    expect(await expectSingleStop(fixture, [() => stop()])).to.deep.equal({
      done: true,
      value: undefined,
    });
  });

  it('onStop fires with stop(reason)', async () => {
    const fixture = createQueueWithOnStopCallback();
    const { stop } = fixture;
    const stopReason = new Error('Stop!');

    await expectPromise(
      expectSingleStop(fixture, [() => stop(stopReason)]),
    ).toRejectWith('Stop!');
  });

  it('abort releases buffered items while producer cleanup is pending', async () => {
    const item = promiseWithResolvers<number>();
    let buffered!: PromiseOrValue<void>;
    let stopped!: PromiseOrValue<void>;
    const queue = new Queue<number>(({ push, stop, onStop }) => {
      onStop(resolveOnNextTick);
      buffered = push(item.promise);
      stopped = stop();
    });
    const next = queue.subscribe().next();

    expect(queue.abort(new Error('aborted'))).to.equal(stopped);
    item.resolve(1);
    await buffered;
    expect(queue.isStopped()).to.equal(false);

    expect(await next).to.deep.equal({ done: true, value: undefined });
  });

  it('cancel discards buffered items and preserves the producer error', async () => {
    const queue = new Queue<number>(({ push, stop }) => {
      push(1);
      stop(new Error('producer failed'));
    });

    await queue.cancel();
    await expectPromise(queue.subscribe().next()).toRejectWith(
      'producer failed',
    );
  });

  it('aborts only unconsumed items after the producer stops', async () => {
    const pending = promiseWithResolvers<number>();
    const discarded: Array<[number, unknown]> = [];
    const queue = new Queue<number>(({ push, stop }) => {
      push(1, recordAbortFor(1));
      push(pending.promise, recordAbortFor(2));
      push(3, recordAbortFor(3));
      stop();
    });
    const items = queue.subscribe();
    expect(await items.next()).to.deep.equal({ done: false, value: [1] });

    const reason = new Error('discard');
    await queue.abort(reason);
    pending.resolve(2);
    await queue.abort(reason);

    expect(discarded).to.deep.equal([
      [2, reason],
      [3, reason],
    ]);
    expect(await items.next()).to.deep.equal({ done: true, value: undefined });

    function recordAbortFor(value: number) {
      return {
        abort(error?: unknown) {
          discarded.push([value, error]);
        },
      };
    }
  });

  it('finishes discarding items when an abort closes the queue again', async () => {
    const discarded: Array<unknown> = [];
    const reason = new Error('discard');
    const queue = new Queue<number>(({ push }) => {
      push(1, {
        abort() {
          queue.abort(new Error('second discard'));
          throw new Error('cleanup failed');
        },
      });
      push(2, {
        abort(error) {
          discarded.push(error);
        },
      });
    });

    await queue.abort(reason);
    expect(discarded).to.deep.equal([reason]);
    await expectPromise(queue.subscribe().next()).toRejectWith('discard');
  });

  it('onStop fires with queue.cancel()', async () => {
    const fixture = createQueueWithOnStopCallback();
    const { queue } = fixture;

    expect(
      await expectSingleStop(fixture, [() => queue.cancel()]),
    ).to.deep.equal({ done: true, value: undefined });
  });

  it('onStop fires with queue.abort()', async () => {
    const fixture = createQueueWithOnStopCallback();
    const { queue } = fixture;
    const abortReason = new Error('Abort!');

    await expectPromise(
      expectSingleStop(fixture, [() => queue.abort(abortReason)]),
    ).toRejectWith('Abort!');
  });

  it('aborts future subscribers when queue.abort() has no pending requests', async () => {
    const queue = new Queue<number>(() => {
      // no pushes
    });
    const abortReason = new Error('Abort!');

    queue.abort(abortReason);

    await expectPromise(queue.subscribe().next()).toRejectWith('Abort!');
  });

  it('allows onStop cleanup callbacks to return non-promises', async () => {
    let stop!: (reason?: unknown) => PromiseOrValue<void>;
    let cleanupCallsCount = 0;
    const queue = new Queue<number>(({ onStop, stop: savedStop }) => {
      stop = savedStop;
      onStop(() => {
        cleanupCallsCount += 1;
        return undefined;
      });
    });

    const sub = queue.subscribe();
    const stopResult = stop();

    expect(isPromise(stopResult)).to.equal(false);
    expect(cleanupCallsCount).to.equal(1);
    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('ignores errors thrown from onStop cleanup callbacks', async () => {
    let stop!: (reason?: unknown) => PromiseOrValue<void>;
    const queue = new Queue<number>(({ onStop, stop: savedStop }) => {
      stop = savedStop;
      onStop(() => {
        throw new Error('cleanup failed');
      });
    });

    const sub = queue.subscribe();

    expect(() => stop()).to.not.throw();
    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('stop requests no-op after stop()', async () => {
    for (const followupStopRequestFactory of createStopRequestVariants) {
      const fixture = createQueueWithOnStopCallback();
      const { stop, queue } = fixture;

      expect(
        // eslint-disable-next-line no-await-in-loop
        await expectSingleStop(fixture, [
          () => stop(),
          followupStopRequestFactory(stop, queue),
        ]),
      ).to.deep.equal({ done: true, value: undefined });
    }
  });

  it('stop requests no-op after stop(reason)', async () => {
    const stopReason = new Error('Stop!');
    for (const followupStopRequestFactory of createStopRequestVariants) {
      const fixture = createQueueWithOnStopCallback();
      const { stop, queue } = fixture;

      // eslint-disable-next-line no-await-in-loop
      await expectPromise(
        expectSingleStop(fixture, [
          () => stop(stopReason),
          followupStopRequestFactory(stop, queue),
        ]),
      ).toRejectWith('Stop!');
    }
  });

  it('stop requests no-op after queue.cancel()', async () => {
    for (const followupStopRequestFactory of createStopRequestVariants) {
      const fixture = createQueueWithOnStopCallback();
      const { stop, queue } = fixture;

      expect(
        // eslint-disable-next-line no-await-in-loop
        await expectSingleStop(fixture, [
          () => queue.cancel(),
          followupStopRequestFactory(stop, queue),
        ]),
      ).to.deep.equal({ done: true, value: undefined });
    }
  });

  it('stop requests no-op after queue.abort()', async () => {
    const abortReason = new Error('Abort!');
    for (const followupStopRequestFactory of createStopRequestVariants) {
      const fixture = createQueueWithOnStopCallback();
      const { stop, queue } = fixture;
      const requestAbort = () => queue.abort(abortReason);
      const followupStopRequest = followupStopRequestFactory(stop, queue);

      // eslint-disable-next-line no-await-in-loop
      await expectPromise(
        expectSingleStop(fixture, [requestAbort, followupStopRequest]),
      ).toRejectWith('Abort!');
    }
  });

  it('throws when registering onStop after stop has been requested', () => {
    let stop!: (reason?: unknown) => PromiseOrValue<void>;
    let onStop!: (cleanup: (reason?: unknown) => PromiseOrValue<void>) => void;
    const queue = new Queue(({ onStop: savedOnStop, stop: savedStop }) => {
      onStop = savedOnStop;
      stop = savedStop;
    });

    stop();
    expect(queue.isStopped()).to.equal(true);

    expect(() => onStop(() => undefined)).to.throw(
      'Cannot register onStop cleanup after stop has been requested.',
    );
  });

  it('should resolve a pending next call when stopped before any pushes', async () => {
    let stop!: (reason?: unknown) => PromiseOrValue<void>;
    const sub = new Queue(({ stop: savedStop }) => {
      stop = savedStop;
    }).subscribe();

    const nextPromise = sub.next();

    stop();

    expect(await nextPromise).to.deep.equal({ done: true, value: undefined });
  });

  it('should allow a consumer to abort a pending call to next', async () => {
    const sub = new Queue(() => {
      // no pushes
    }).subscribe();

    const nextPromise = sub.next();
    await sub.return();
    expect(await nextPromise).to.deep.equal({ done: true, value: undefined });
  });

  it('should allow saving the push function', async () => {
    let push!: (item: number) => PromiseOrValue<void>;
    const sub = new Queue(({ push: savedPush }) => {
      push = savedPush;
    }).subscribe();

    await resolveOnNextTick();
    push(1);
    push(2);
    push(3);

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3],
    });
  });

  it('delivers queued items before rejecting on sync executor error', async () => {
    const sub = new Queue(({ push }) => {
      push(1);
      throw new Error('Oops');
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });
    await expectPromise(sub.next()).toRejectWith('Oops');
  });

  it('waits for async onStop cleanup after sync executor error', async () => {
    const { promise: cleanup, resolve: resolveCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const cleanupHooks = {
      cleanup: () => cleanup,
    };
    const cleanupSpy = spyOnMethod(cleanupHooks, 'cleanup');
    const sub = new Queue(({ onStop }) => {
      onStop(cleanupHooks.cleanup);
      throw new Error('Oops');
    }).subscribe();

    const nextPromise = sub.next();
    let nextSettled = false;
    nextPromise.then(
      () => {
        nextSettled = true;
      },
      () => {
        nextSettled = true;
      },
    );

    await resolveOnNextTick();
    expect(cleanupSpy.callCount).to.equal(1);
    expect(nextSettled).to.equal(false);

    resolveCleanup();

    await expectPromise(nextPromise).toRejectWith('Oops');
    expect(nextSettled).to.equal(true);
  });

  it('delivers queued items before rejecting on async executor error', async () => {
    const sub = new Queue(async ({ push }) => {
      push(1);
      await resolveOnNextTick();
      throw new Error('Oops');
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });
    await expectPromise(sub.next()).toRejectWith('Oops');
  });

  it('reports an executor failure even when its reason is undefined', async () => {
    const queues = [
      new Queue(fail),
      new Queue(() => Promise.resolve().then(fail)),
    ];
    const reasons = queues.map((queue) =>
      expectPromise(queue.subscribe().next()).toReject(),
    );
    expect(await expectEqualPromisesOrValues(reasons)).to.equal(undefined);

    function fail(): never {
      // eslint-disable-next-line no-throw-literal, @typescript-eslint/only-throw-error
      throw undefined;
    }
  });

  it('should skip payloads when reduced to undefined, skipping first async payload', async () => {
    const sub = new Queue<number>(async ({ push }) => {
      for (let i = 1; i <= 14; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await resolveOnNextTick();
        push(i);
      }
    }).subscribe((batch) => {
      const arr = Array.from(batch);
      if (arr[0] % 2 === 0) {
        return arr;
      }
    });
    expect(await sub.next()).to.deep.equal({ done: false, value: [2] });
    expect(await sub.next()).to.deep.equal({ done: false, value: [6] });
    expect(await sub.next()).to.deep.equal({ done: false, value: [10] });
  });

  it('accepts async reducer functions', async () => {
    const sub = new Queue<number>(({ push, stop }) => {
      push(1);
      push(2);
      stop();
    }).subscribe(async (batch) => {
      await resolveOnNextTick();
      return Array.from(batch);
    });

    expect(await sub.next()).to.deep.equal({ done: false, value: [1, 2] });
    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('forEachBatch resolves once the queue is drained', async () => {
    const batches: Array<ReadonlyArray<number>> = [];
    const queue = new Queue<number>(async ({ push, stop }) => {
      push(1);
      await new Promise((resolve) => {
        setTimeout(resolve);
      });
      push(2);
      stop();
    });

    await queue.forEachBatch((batch) => {
      batches.push(Array.from(batch));
    });

    expect(batches).to.deep.equal([[1], [2]]);
  });

  it('allows async reducers to drain the batch later', async () => {
    const queue = new Queue<number>(({ push, stop }) => {
      push(1);
      push(2);
      stop();
    });

    const batches: Array<Generator<number>> = [];
    const finished = queue.forEachBatch((batch) => {
      batches.push(batch);
    });

    await resolveOnNextTick();

    const results = batches.flatMap((batch) => Array.from(batch));

    await finished;

    expect(results).to.deep.equal([1, 2]);
  });

  it('continues forEachBatch when the reducer closes a batch after one item', async () => {
    const queue = new Queue<number>(async ({ push, stop }) => {
      await push(1);
      await push(2);
      stop();
    });
    const values: Array<number> = [];
    await queue.forEachBatch((batch) => {
      const first = batch.next();
      invariant(!first.done);
      values.push(first.value);
      batch.return();
    });
    expect(values).to.deep.equal([1, 2]);
  });

  it('forEachBatch rejects when the reducer throws', async () => {
    const error = new Error('Oops');
    const reasons: Array<unknown> = [];
    const queue = new Queue<number>(({ push, onStop }) => {
      onStop((reason) => {
        reasons.push(reason);
      });
      push(1);
    });

    await expectPromise(
      queue.forEachBatch(() => {
        throw error;
      }),
    ).toRejectWith(error.message);
    expect(reasons).to.deep.equal([error]);
    expect(queue.isStopped()).to.equal(true);
  });

  it('next() rejects when the reducer throws after the producer calls stop()', async () => {
    let released = false;
    const queue = new Queue<number>(async ({ push, stop }) => {
      const buffered = push(1);
      stop();
      await buffered;
      released = true;
    });
    const sub = queue.subscribe(() => {
      throw new Error('cannot process batch');
    });

    await expectPromise(sub.next()).toRejectWith('cannot process batch');
    expect(released).to.equal(true);
  });

  it('should condense pushes reduced into the same batch', async () => {
    let push!: (item: number) => PromiseOrValue<void>;
    const itemsToAdd = [3, 4];
    const items: Array<number> = [];
    const sub = new Queue<number>(({ push: savedPush }) => {
      push = savedPush;
    }).subscribe((batch) => {
      for (const item of batch) {
        const itemToAdd = itemsToAdd.shift();
        if (itemToAdd !== undefined) {
          push(itemToAdd);
        }
        items.push(item);
      }
      return items;
    });

    await resolveOnNextTick();
    push(1);
    push(2);

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3, 4],
    });
  });

  it('finishes when a reducer takes the last item without reading past it', async () => {
    const queue = new Queue<number>(({ push, stop }) => {
      push(1);
      push(2);
      stop();
    });
    const sub = queue.subscribe((batch) => batch.next().value);
    expect(await sub.next()).to.deep.equal({ done: false, value: 1 });
    expect(await sub.next()).to.deep.equal({ done: false, value: 2 });
    expect(await sub.next()).to.deep.equal({ done: true, value: undefined });
  });

  it('exposes capacity controllers for fine-grained backpressure', async () => {
    let push!: (item: number) => PromiseOrValue<void>;
    const queue = new Queue<number>(({ push: savedPush }) => {
      push = savedPush;
    }, 1);

    const sub = queue.subscribe();

    expect(queue.getCapacity()).to.equal(1);
    queue.setCapacity(3);

    expect(push(1)).to.equal(undefined);
    expect(push(2)).to.equal(undefined);
    const push3 = push(3);
    let resumed = false;
    invariant(isPromise(push3));
    push3.then(() => {
      resumed = true;
    });

    expect(await sub.next()).to.deep.equal({ done: false, value: [1, 2, 3] });
    await Promise.resolve(push3);
    expect(resumed).to.equal(true);
    await sub.return();
  });

  it('should release pending pushes in order when a partial batch makes room', async () => {
    const resumed: Array<number> = [];
    const queue = new Queue<number>(({ push }) => {
      for (const item of [1, 2, 3, 4, 5]) {
        const wait = push(item);
        if (isPromise(wait)) {
          wait.then(() => resumed.push(item));
        }
      }
    }, 4);
    const sub = queue.subscribe((batch) => batch.next().value);

    expect((await sub.next()).value).to.equal(1);
    expect(resumed).to.deep.equal([]);
    expect((await sub.next()).value).to.equal(2);
    expect(resumed).to.deep.equal([4, 5]);
    await sub.return();
  });

  it('resolves pending pushes when capacity increases', async () => {
    let push!: (item: number) => PromiseOrValue<void>;
    const queue = new Queue<number>(({ push: savedPush }) => {
      push = savedPush;
    }, 1);

    const sub = queue.subscribe();

    const push1 = push(1);
    const push2 = push(2);
    let resolved1 = false;
    let resolved2 = false;
    invariant(isPromise(push1));
    push1.then(() => {
      resolved1 = true;
    });
    invariant(isPromise(push2));
    push2.then(() => {
      resolved2 = true;
    });

    await resolveOnNextTick();
    expect(resolved1).to.equal(false);
    expect(resolved2).to.equal(false);

    expect(queue.getCapacity()).to.equal(1);
    queue.setCapacity(3);

    await resolveOnNextTick();
    expect(resolved1).to.equal(true);
    expect(resolved2).to.equal(true);

    await sub.return();
  });

  it('wakes waiting next calls when batches finish', async () => {
    let resolvePush!: (value: number) => void;
    const sub = new Queue(({ push }) => {
      push(1);
      push(
        new Promise<number>((resolve) => {
          resolvePush = resolve;
        }),
      );
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });

    const nextPromise = sub.next();
    resolvePush(2);

    expect(await nextPromise).to.deep.equal({ done: false, value: [2] });

    const thirdPromise = sub.next();
    await sub.return();

    expect(await thirdPromise).to.deep.equal({ done: true, value: undefined });
  });

  it('should yield promised items in order once resolved', async () => {
    const sub = new Queue(({ push }) => {
      push(Promise.resolve(1));
      push(Promise.resolve(2));
      push(Promise.resolve(3));
      push(Promise.resolve(4));
      push(Promise.resolve(5));
      push(Promise.resolve(6));
    }).subscribe();

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1, 2, 3, 4, 5, 6],
    });
  });

  it('should yield promised items in order even if stopped', async () => {
    const sub = new Queue(({ push, stop }) => {
      push(Promise.resolve(1));
      stop();
    }).subscribe();

    expect(await sub.next()).to.deep.equal({
      done: false,
      value: [1],
    });
    expect(await sub.next()).to.deep.equal({
      done: true,
      value: undefined,
    });
  });

  it('should pause batches behind pending promises', async () => {
    let resolve2!: (value: number) => void;
    const sub = new Queue(({ push }) => {
      push(1);
      const { promise, resolve } = promiseWithResolvers<number>();
      resolve2 = () => resolve(2);
      push(promise);
      push(3);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });

    resolve2(2);

    expect(await sub.next()).to.deep.equal({ done: false, value: [2, 3] });
  });

  it('should pause batches behind pending promises', async () => {
    let resolve2!: (value: number) => void;
    let resolve5!: (value: number) => void;
    const sub = new Queue(({ push }) => {
      push(1);
      const { promise: promise2, resolve: _resolve2 } =
        promiseWithResolvers<number>();
      resolve2 = _resolve2;
      push(promise2);
      push(3);
      push(4);
      const { promise: promise5, resolve: _resolve5 } =
        promiseWithResolvers<number>();
      resolve5 = _resolve5;
      push(promise5);
      push(6);
      push(7);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });

    resolve2(2);

    expect(await sub.next()).to.deep.equal({ done: false, value: [2, 3, 4] });

    resolve5(5);

    expect(await sub.next()).to.deep.equal({ done: false, value: [5, 6, 7] });
  });

  it('should abort on errored promise with a pending next', async () => {
    let reject!: (reason: unknown) => void;
    let released = false;
    const queue = new Queue(async ({ push }) => {
      push(1);
      const { promise, reject: _reject } = promiseWithResolvers<number>();
      reject = _reject;
      push(promise);
      await push(3);
      released = true;
    });
    const sub = queue.subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });

    const nextPromise = sub.next();
    expect(released).to.equal(false);

    reject(new Error('Oops'));

    await expectPromise(nextPromise).toRejectWith('Oops');
    expect(released).to.equal(true);
    expect(await queue.subscribe().next()).to.deep.equal({
      done: true,
      value: undefined,
    });
  });

  it('should abort on errored promise without pending next', async () => {
    let reject!: (reason: unknown) => void;
    const sub = new Queue(({ push }) => {
      push(1);
      const { promise, reject: _reject } = promiseWithResolvers<number>();
      reject = _reject;
      push(promise);
      push(3);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });

    reject(new Error('Oops'));

    await resolveOnNextTick();
    await resolveOnNextTick();

    await expectPromise(sub.next()).toRejectWith('Oops');
  });

  it('should abort on errored promise after resuming from normal promise', async () => {
    const sub = new Queue(({ push }) => {
      push(Promise.resolve(1));
      push(Promise.reject(new Error('Oops')));
      push(3);
    }).subscribe();

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });

    await expectPromise(sub.next()).toRejectWith('Oops');
  });

  it('should abort on errored promise while stop() cleanup is pending', async () => {
    let released = false;
    const queue = new Queue<number>(async ({ push, stop, onStop }) => {
      onStop(resolveOnNextTick);
      push(Promise.reject(new Error('item failed')));
      const buffered = push(2);
      stop(new Error('producer failed'));
      await buffered;
      released = true;
    });

    await expectPromise(queue.subscribe().next()).toRejectWith('item failed');
    expect(released).to.equal(true);
    expect(await queue.subscribe().next()).to.deep.equal({
      done: true,
      value: undefined,
    });
  });

  it('should resolve push promise when an item is consumed', async () => {
    let pushed = false;
    const sub = new Queue(({ push }) => {
      const push1 = push(1);
      invariant(isPromise(push1));
      push1.then(() => {
        pushed = true;
      });
    }).subscribe();

    expect(pushed).to.equal(false);

    expect(await sub.next()).to.deep.equal({ done: false, value: [1] });
    expect(pushed).to.equal(true);
  });

  it('should resolve push promise when stopped before consumption', async () => {
    let pushed1 = false;
    let pushed2 = false;
    const sub = new Queue(({ push }) => {
      const push1 = push(1);
      invariant(isPromise(push1));
      push1.then(() => {
        pushed1 = true;
      });
      const push2 = push(
        new Promise<number>(() => {
          // never resolve
        }),
      );
      invariant(isPromise(push2));
      push2.then(() => {
        pushed2 = true;
      });
    }).subscribe();

    expect(pushed1).to.equal(false);
    expect(pushed2).to.equal(false);

    await sub.return();

    await resolveOnNextTick();

    expect(pushed1).to.equal(true);
    expect(pushed2).to.equal(true);
  });

  it('should resolve started promise when iteration begins', async () => {
    let startedPromise!: Promise<void>;
    let started = false;
    const sub = new Queue(({ started: _startedPromise }) => {
      startedPromise = _startedPromise;

      startedPromise.then(() => {
        started = true;
      });
    }).subscribe();

    expect(started).to.equal(false);

    sub.next();

    await resolveOnNextTick();

    expect(started).to.equal(true);
  });

  it('cancels existing requests when calling cancel', async () => {
    const queue = new Queue(({ push }) => {
      push(
        new Promise(() => {
          // never resolves
        }),
      );
    });
    const sub = queue.subscribe();

    const nextPromise = sub.next();
    expect(queue.cancel()).to.equal(undefined);

    expect(await nextPromise).to.deep.equal({ done: true, value: undefined });
  });

  it('aborts existing requests when calling abort', async () => {
    const queue = new Queue(({ push }) => {
      push(
        new Promise(() => {
          // never resolves
        }),
      );
    });
    const sub = queue.subscribe();

    const nextPromise = sub.next();
    expect(queue.abort(new Error('Abort!'))).to.equal(undefined);

    await expectPromise(nextPromise).toRejectWith('Abort!');
  });
});
