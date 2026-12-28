import { describe, it } from 'node:test';

import { expect } from 'chai';

import { FifoQueue } from '../FifoQueue.ts';

describe('FifoQueue', () => {
  it('preserves duplicates and insertion order across interleaved reads and writes', () => {
    const queue = new FifoQueue<number>();
    queue.push(1);
    queue.push(2);
    queue.push(2);

    expect(queue.peek()).to.equal(1);
    expect(queue.shift()).to.equal(1);
    queue.push(3);
    expect(queue.length).to.equal(3);
    expect(queue.shift()).to.equal(2);
    expect(queue.peek()).to.equal(2);
    expect(queue.shift()).to.equal(2);
    expect(queue.shift()).to.equal(3);
    expect(queue.length).to.equal(0);
  });

  it('returns undefined when reading an empty queue', () => {
    const queue = new FifoQueue<string>();
    expect(queue.peek()).to.equal(undefined);
    expect(queue.shift()).to.equal(undefined);
  });

  it('can store undefined', () => {
    const queue = new FifoQueue<string | undefined>();
    queue.push(undefined);
    expect(queue.length).to.equal(1);
    expect(queue.shift()).to.equal(undefined);
    expect(queue.length).to.equal(0);
  });

  it('can be reused after draining', () => {
    const queue = new FifoQueue<string>();
    queue.push('first');
    expect(queue.shift()).to.equal('first');

    queue.push('next');
    expect(queue.shift()).to.equal('next');
  });
});
