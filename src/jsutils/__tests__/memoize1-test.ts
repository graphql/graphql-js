import { expect } from 'chai';
import { describe, it } from 'mocha';

import { memoize1 } from '../memoize1';

describe('memoize1', () => {
  it('reuses results only for the same object', () => {
    const wrap = memoize1((key: object) => ({ key }));
    const first = {};
    const second = {};

    expect(wrap(first)).to.equal(wrap(first));
    expect(wrap(first)).not.to.equal(wrap(second));
  });
});
