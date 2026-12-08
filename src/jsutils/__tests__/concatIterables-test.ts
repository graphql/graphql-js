import { describe, it } from 'node:test';

import { expect } from 'chai';

import { concatIterables } from '../concatIterables.ts';

describe('concatIterables', () => {
  it('starts the next iterable only after exhausting the current one', () => {
    let started = false;

    function* second() {
      started = true;
      yield 2;
    }

    const values = concatIterables(new Set([1]), second());

    expect(values.next().value).to.equal(1);
    expect(started).to.equal(false);
    expect([...values]).to.deep.equal([2]);
  });
});
