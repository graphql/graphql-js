import { describe, it } from 'node:test';

import { expect } from 'chai';

import { returnIteratorCatchingErrors } from '../returnIteratorCatchingErrors.ts';

describe('returnIteratorCatchingErrors', () => {
  it('leaves an iterator without a return method at its current position', async () => {
    const iterator = ['first'].values();
    await returnIteratorCatchingErrors(iterator);
    expect(iterator.next()).to.deep.equal({ value: 'first', done: false });
  });

  it('handles errors thrown by a synchronous return', async () => {
    let returned = false;
    await returnIteratorCatchingErrors({
      next: () => ({ done: true, value: undefined }),
      return() {
        returned = true;
        throw new Error('cleanup failed');
      },
    });
    expect(returned).to.equal(true);
  });
});
