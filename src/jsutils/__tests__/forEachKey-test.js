import { expect } from 'chai';
import { describe, it } from 'mocha';

import { forEachKey } from '../forEachKey';

describe('forEachKey', () => {
  it('visits only own enumerable string keys', () => {
    const object = Object.assign(Object.create({ inherited: true }), {
      own: true,
      [Symbol.iterator]: true,
    });
    Object.defineProperty(object, 'hidden', { value: true });

    const keys = [];
    forEachKey(object, (key) => {
      keys.push(key);
    });
    expect(keys).to.deep.equal(['own']);
  });
});
