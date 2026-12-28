import { expect } from 'chai';
import { describe, it } from 'mocha';

import { enumerableKeys } from '../enumerableKeys';

describe('enumerableKeys', () => {
  it('yields only own enumerable string keys', () => {
    const object = Object.assign(Object.create({ inherited: true }), {
      own: true,
      [Symbol('key')]: true,
    });
    Object.defineProperty(object, 'hidden', { value: true });

    expect([...enumerableKeys(object)]).to.deep.equal(['own']);
  });
});
