import { describe, it } from 'mocha';

import { expect } from 'chai';

import addToMap from '../addToMap';

describe('addToMap', () => {
  it('groups items by key in insertion order', () => {
    const groups: Map<string, Array<number>> = new Map();

    expect(groups.size).to.equal(0);

    addToMap(groups, 'a', 1);
    addToMap(groups, 'b', 2);
    addToMap(groups, 'c', 3);
    addToMap(groups, 'b', 4);
    addToMap(groups, 'c', 5);
    addToMap(groups, 'c', 6);
    expect(groups.get('a')).to.deep.equal([1]);
    expect(groups.get('b')).to.deep.equal([2, 4]);
    expect(groups.get('c')).to.deep.equal([3, 5, 6]);
  });
});
