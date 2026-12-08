import { describe, it } from 'node:test';

import { expect } from 'chai';

import { enumerableKeys } from '../enumerableKeys.ts';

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
