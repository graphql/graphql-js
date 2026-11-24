import { describe, it } from 'node:test';

import { assert, expect } from 'chai';

import { spyOnMethod } from '../../__testUtils__/spyOn.ts';

import { isIterableObject } from '../../jsutils/isIterableObject.ts';
import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';

import { GraphQLList } from '../../type/definition.ts';
import { GraphQLString } from '../../type/scalars.ts';

import { AsyncWorkTracker } from '../AsyncWorkTracker.ts';
import { BufferedStreamItems } from '../BufferedStreamItems.ts';

describe('BufferedStreamItems', () => {
  it('reads a custom nested iterator once and preserves its values for delivery', () => {
    const calls: Array<string> = [];
    const row = Object.assign([Promise.resolve('unused')], {
      *[Symbol.iterator]() {
        calls.push('next');
        yield 'custom';
      },
    });

    const tracker = new AsyncWorkTracker();
    const [buffered] = new BufferedStreamItems(
      [row].values(),
      new GraphQLList(GraphQLString),
      tracker,
    );
    assert(isIterableObject(buffered));
    expect(Array.from(buffered)).to.deep.equal(['custom']);
    expect(tracker.wait()).to.equal(undefined);
    expect(calls).to.deep.equal(['next']);
  });

  it('releases unread rows without observing their promised items again', async () => {
    const item = Promise.resolve('item');
    const observed = spyOnMethod(item, 'then');
    const tracker = new AsyncWorkTracker();
    const rows = new BufferedStreamItems(
      [[item]].values(),
      new GraphQLList(GraphQLString),
      tracker,
    );
    expect(observed.callCount).to.equal(1);
    expect(rows.return()).to.deep.equal({ done: true, value: undefined });
    expect(rows.next()).to.deep.equal({ done: true, value: undefined });
    await tracker.wait();
    expect(observed.callCount).to.equal(1);
  });

  it('closes an async row that arrives after the buffer is returned', async () => {
    const pending = promiseWithResolvers<AsyncIterable<string>>();
    const tracker = new AsyncWorkTracker();
    const rows = new BufferedStreamItems(
      [pending.promise].values(),
      new GraphQLList(GraphQLString),
      tracker,
    );
    rows.return();
    const events = values();
    const next = spyOnMethod(events, 'next');
    const close = spyOnMethod(events, 'return');
    pending.resolve(events);
    await tracker.wait();
    expect(next.callCount).to.equal(0);
    expect(close.callCount).to.equal(1);

    async function* values() {
      yield await Promise.resolve('unused');
    }
  });

  it('keeps promises observed before iteration fails', async () => {
    const observed: Array<string> = [];
    const tracker = new AsyncWorkTracker();
    const buffered = new BufferedStreamItems(values(), GraphQLString, tracker);
    await tracker.wait();
    expect(observed).to.deep.equal(['first', 'second']);
    expect(() => Array.from(buffered)).to.throw('iteration failed');

    function* values() {
      yield item('first');
      yield item('second');
      throw new Error('iteration failed');
    }

    function item(name: string): PromiseLike<string> {
      const promise = Promise.resolve(name);
      return {
        then(resolve, reject) {
          observed.push(name);
          return promise.then(resolve, reject);
        },
      };
    }
  });
});
