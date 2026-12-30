import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { expect } from 'chai';

import { expectEqualPromisesOrValues } from '../../__testUtils__/expectEqualPromisesOrValues.ts';
import { resolveOnNextTick } from '../../__testUtils__/resolveOnNextTick.ts';
import { spyOn, spyOnMethod } from '../../__testUtils__/spyOn.ts';

import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';

import { GraphQLList } from '../../type/definition.ts';
import { GraphQLString } from '../../type/scalars.ts';

import { AsyncWorkTracker } from '../AsyncWorkTracker.ts';
import { createSharedExecutionContext } from '../createSharedExecutionContext.ts';

function observableThenable<T>(value: T) {
  const promise = Promise.resolve(value);
  return { then: spyOn(promise.then.bind(promise)) };
}

describe('AsyncWorkTracker', () => {
  it('continues tracking work after a then method throws', async () => {
    const tracker = new AsyncWorkTracker();
    const pending = promiseWithResolvers<string>();
    tracker.addValues([
      {
        then() {
          throw new Error('cannot register handler');
        },
      },
      pending.promise,
    ]);
    expect(tracker.wait()).to.be.instanceOf(Promise);
    pending.resolve('done');
    await tracker.wait();
  });

  it('works to track promises', async () => {
    const tracker = new AsyncWorkTracker();
    const delayed = promiseWithResolvers<number>();

    tracker.add(delayed.promise);
    expect(tracker.pendingAsyncWorkCount).to.equal(1);
    delayed.resolve(1);
    await resolveOnNextTick();
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });

  it('tracks pending work when a synchronous thenable resolves and throws', async () => {
    const tracker = new AsyncWorkTracker();
    const pending = promiseWithResolvers<string>();
    tracker.add(pending.promise);

    tracker.addValues([
      {
        then(onFulfilled?: ((value: unknown) => unknown) | null) {
          onFulfilled?.(undefined);
          throw new Error('after resolve');
        },
      },
    ]);

    expect(tracker.pendingAsyncWorkCount).to.equal(1);
    const waitPromise = tracker.wait();
    expect(waitPromise).to.be.instanceOf(Promise);
    pending.resolve('done');
    await waitPromise;
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });

  it('ignores duplicate settlements from a custom thenable', async () => {
    const tracker = new AsyncWorkTracker();
    const pending = promiseWithResolvers<string>();
    tracker.add(pending.promise);

    tracker.add({
      then(onFulfilled, onRejected) {
        onFulfilled?.(1);
        onRejected?.(new Error('duplicate'));
        return new Promise<never>(() => undefined);
      },
    });

    expect(tracker.pendingAsyncWorkCount).to.equal(1);
    const waitPromise = tracker.wait();
    expect(waitPromise).to.be.instanceOf(Promise);
    pending.resolve('done');
    await waitPromise;
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });

  it('does not spuriously resolve idle waiter on synchronous thenable settlement', async () => {
    const tracker = new AsyncWorkTracker();
    const pending = promiseWithResolvers<string>();
    tracker.add(pending.promise);

    const waitPromise = tracker.wait();
    const idleBefore = tracker.idle;
    expect(idleBefore).to.not.equal(undefined);

    tracker.add({
      then(onFulfilled) {
        onFulfilled?.(undefined);
        return new Promise<never>(() => undefined);
      },
    });

    expect(tracker.idle).to.equal(idleBefore);
    expect(tracker.pendingAsyncWorkCount).to.equal(1);
    pending.resolve('done');
    await waitPromise;
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });
});

describe('promiseAllTrackOnReject', () => {
  it('resolves like Promise.all', async () => {
    const tracker = new AsyncWorkTracker();

    const values = [Promise.resolve(1), Promise.resolve(2), Promise.resolve(3)];

    await expectEqualPromisesOrValues([
      tracker.promiseAllTrackOnReject(values),
      Promise.all(values),
    ]);
  });

  it('resolves synchronous values without tracking', async () => {
    const tracker = new AsyncWorkTracker();

    const result = await tracker.promiseAllTrackOnReject([1, 2, 3]);

    expect(result).to.deep.equal([1, 2, 3]);
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });

  it('does not add an extra microtask on fulfilled promiseAll results', async () => {
    const tracker = new AsyncWorkTracker();
    let settled = false;

    const promise = Promise.resolve(1);
    const trackedPromise = tracker.promiseAllTrackOnReject([promise]);
    trackedPromise.then(
      () => {
        settled = true;
      },
      () => undefined,
    );
    await Promise.all([promise]);
    expect(settled).to.equal(true);
  });

  it('tracks all promises only after rejection', async () => {
    const delayed = promiseWithResolvers<undefined>();
    const tracker = new AsyncWorkTracker();
    const result = tracker.promiseAllTrackOnReject([
      Promise.reject(new Error('bad')),
      delayed.promise,
    ] as const);
    expect(tracker.pendingAsyncWorkCount).to.equal(0);

    await result.catch(() => undefined);
    expect(tracker.pendingAsyncWorkCount).to.equal(1);
    delayed.resolve(undefined);

    await resolveOnNextTick();
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });

  it('tracks promises until they settle and catches later rejections', async () => {
    let unhandledRejection: unknown = null;
    const unhandledRejectionListener = (reason: unknown) => {
      unhandledRejection = reason;
    };
    // eslint-disable-next-line no-undef
    process.on('unhandledRejection', unhandledRejectionListener);

    const tracker = new AsyncWorkTracker();
    const delayed = promiseWithResolvers<undefined>();
    const result = tracker.promiseAllTrackOnReject([
      Promise.reject(new Error('bad')),
      delayed.promise,
    ] as const);

    await result.catch(() => undefined);
    expect(tracker.pendingAsyncWorkCount).to.equal(1);

    delayed.reject(new Error('late bad'));
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    // eslint-disable-next-line no-undef
    process.removeListener('unhandledRejection', unhandledRejectionListener);

    expect(tracker.pendingAsyncWorkCount).to.equal(0);
    expect(unhandledRejection).to.equal(null);
  });
});

describe('resolver promiseAll', () => {
  it('tracks the original promises if the resolver changes its inputs', async () => {
    const { asyncWorkTracker, getAsyncHelpers } = createSharedExecutionContext(
      () => undefined,
    );
    const pending = promiseWithResolvers<number>();
    const callable = Object.assign(() => undefined, {
      then: pending.promise.then.bind(pending.promise),
    });
    const fault = new Error('failed');
    const inputs = [1, callable, Promise.reject(fault)];
    const result = getAsyncHelpers().promiseAll<unknown>(inputs);
    inputs.length = 0;

    expect(await result.catch((error: unknown) => error)).to.equal(fault);
    expect(asyncWorkTracker.wait()).to.be.instanceOf(Promise);
    pending.resolve(1);
    await asyncWorkTracker.wait();
  });

  it('preserves the original error when the input array becomes inaccessible', async () => {
    const tracker = new AsyncWorkTracker();
    const fault = new Error('first failure');
    const { proxy, revoke } = Proxy.revocable([Promise.reject(fault)], {});
    const result = tracker.promiseAll(proxy);
    revoke();
    expect(await result.catch((reason: unknown) => reason)).to.equal(fault);
    expect(tracker.wait()).to.equal(undefined);
  });
});

describe('wait', () => {
  it('returns synchronously when there is no pending async work', () => {
    const tracker = new AsyncWorkTracker();
    expect(tracker.wait()).to.equal(undefined);
  });

  it('waits when tracked async work is present', async () => {
    const tracker = new AsyncWorkTracker();

    const delayed = promiseWithResolvers<undefined>();
    tracker.add(delayed.promise);

    let settled = false;
    const maybeWait = tracker.wait();
    expect(maybeWait).to.be.instanceOf(Promise);
    const wait = Promise.resolve(maybeWait).then(() => {
      settled = true;
    });
    await resolveOnNextTick();
    expect(settled).to.equal(false);

    delayed.resolve(undefined);
    await wait;
    expect(settled).to.equal(true);
  });

  it('keeps waiting when tracked async work is followed by more tracked async work', async () => {
    const tracker = new AsyncWorkTracker();

    const delayed = promiseWithResolvers<undefined>();
    tracker.add(delayed.promise);

    let settled = false;
    const maybeWait = tracker.wait();
    expect(maybeWait).to.be.instanceOf(Promise);
    const wait = Promise.resolve(maybeWait).then(() => {
      settled = true;
    });
    await resolveOnNextTick();
    expect(settled).to.equal(false);

    delayed.resolve(undefined);

    const anotherDelayed = promiseWithResolvers<undefined>();
    tracker.add(anotherDelayed.promise);
    await resolveOnNextTick();
    expect(settled).to.equal(false);

    anotherDelayed.resolve(undefined);

    await wait;
    expect(settled).to.equal(true);
  });

  it('does not wait for side-effect promiseAll tracking added on next microtask', async () => {
    const tracker = new AsyncWorkTracker();
    const delayed = promiseWithResolvers<undefined>();

    tracker
      .promiseAllTrackOnReject([
        Promise.reject(new Error('bad')),
        delayed.promise,
      ])
      .catch(() => undefined);

    const maybeWait = tracker.wait();
    expect(maybeWait).to.equal(undefined);

    await resolveOnNextTick();
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
    await resolveOnNextTick();
    expect(tracker.pendingAsyncWorkCount).to.be.greaterThan(0);

    delayed.resolve(undefined);
    await tracker.wait();
    await resolveOnNextTick();
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });
});

describe('AsyncWorkTracker.collectIteratorPromises', () => {
  it('observes later items when one cannot be tracked', async () => {
    const tracker = new AsyncWorkTracker();
    const later = observableThenable('later');
    const items = [
      {
        then() {
          throw new Error('cannot register handler');
        },
      },
      later,
    ];
    tracker.collectIteratorPromises(items.values(), GraphQLString);
    await tracker.wait();
    expect(later.then.callCount).to.equal(1);
  });

  it('collects promise values until completion', async () => {
    const first = observableThenable(1);
    const second = observableThenable(2);
    const values: Array<unknown> = [first, 'x', second];

    const iterator: Iterator<unknown> = {
      next() {
        const value = values.shift();
        if (value === undefined) {
          return { done: true, value: undefined };
        }
        return { done: false, value };
      },
    };

    const tracker = new AsyncWorkTracker();
    tracker.collectIteratorPromises(iterator, GraphQLString);
    await tracker.wait();
    expect(first.then.callCount).to.equal(1);
    expect(second.then.callCount).to.equal(1);
  });

  it('observes collected promises when draining throws', async () => {
    const first = observableThenable(1);
    let nextCalls = 0;

    const iterator: Iterator<unknown> = {
      next() {
        nextCalls += 1;
        if (nextCalls === 1) {
          return { done: false, value: first };
        }
        throw new Error('bad');
      },
    };

    const tracker = new AsyncWorkTracker();
    tracker.collectIteratorPromises(iterator, GraphQLString);
    await tracker.wait();
    expect(first.then.callCount).to.equal(1);
  });

  it('tracks remaining values through nested promised lists', async () => {
    const tracker = new AsyncWorkTracker();
    const item = promiseWithResolvers<string>();
    const rows = [null, Promise.resolve(new Set([item.promise]))];
    tracker.collectIteratorPromises(
      rows.values(),
      new GraphQLList(GraphQLString),
    );
    let finished = false;
    const wait = Promise.resolve(tracker.wait()).then(() => {
      finished = true;
    });
    await setImmediate();
    expect(finished).to.equal(false);
    item.reject(new Error('late'));
    await wait;
  });

  it('keeps previously yielded work and closes an iterator if draining throws', async () => {
    const tracker = new AsyncWorkTracker();
    const item = promiseWithResolvers<string>();
    const iterator = values();
    const returned = spyOnMethod(iterator, 'return');
    tracker.collectIteratorPromises(iterator, GraphQLString);
    expect(returned.callCount).to.equal(1);
    expect(tracker.wait()).to.be.instanceOf(Promise);
    item.reject(new Error('late'));
    await tracker.wait();

    function* values() {
      yield item.promise;
      throw new Error('next failed');
    }
  });

  it('exhausts the cursor returned by a discarded list', () => {
    const close = spyOn(() => ({ done: true, value: undefined }));
    const value = observableThenable('item');
    const cursor = Object.assign([value].values(), { return: close });
    const items = {
      [Symbol.iterator]: () => cursor,
    };

    const tracker = new AsyncWorkTracker();
    tracker.collectListValue(items, new GraphQLList(GraphQLString));
    expect(value.then.callCount).to.equal(1);
    expect(close.callCount).to.equal(0);
  });

  it('tracks cleanup of a discarded async list without pulling items', async () => {
    const tracker = new AsyncWorkTracker();
    const cleanup = promiseWithResolvers<IteratorResult<string>>();
    const source = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        throw new Error('unexpected next');
      },
      return() {
        return cleanup.promise;
      },
    };
    const returned = spyOnMethod(source, 'return');
    const next = spyOnMethod(source, 'next');
    tracker.collectListValue(source, new GraphQLList(GraphQLString));
    expect(returned.callCount).to.equal(1);
    expect(next.callCount).to.equal(0);
    expect(tracker.wait()).to.be.instanceOf(Promise);
    cleanup.resolve({ done: true, value: undefined });
    await tracker.wait();
  });

  it('continues past an item whose iterator cannot be acquired', async () => {
    const tracker = new AsyncWorkTracker();
    const item = promiseWithResolvers<string>();
    const invalid = {
      [Symbol.iterator]() {
        throw new Error('invalid');
      },
    };
    tracker.collectIteratorPromises(
      [invalid, [item.promise]].values(),
      new GraphQLList(GraphQLString),
    );
    expect(tracker.wait()).to.be.instanceOf(Promise);
    item.resolve('ok');
    await tracker.wait();
  });

  it('tracks promised list items when a custom list thenable returns undefined from then', async () => {
    const tracker = new AsyncWorkTracker();
    const item = promiseWithResolvers<string>();
    const listThenable = {
      then(onFulfilled?: ((value: ReadonlyArray<unknown>) => unknown) | null) {
        queueMicrotask(() => {
          onFulfilled?.([item.promise]);
        });
      },
    };
    tracker.collectListValue(listThenable, new GraphQLList(GraphQLString));
    expect(tracker.wait()).to.be.instanceOf(Promise);
    let finished = false;
    const wait = Promise.resolve(tracker.wait()).then(() => {
      finished = true;
    });
    await setImmediate();
    expect(finished).to.equal(false);
    item.resolve('ok');
    await wait;
    expect(tracker.pendingAsyncWorkCount).to.equal(0);
  });
});
