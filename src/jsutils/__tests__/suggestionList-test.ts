import { describe, it } from 'node:test';

import { expect } from 'chai';

import { suggestionList } from '../suggestionList.ts';

function expectSuggestions(input: string, options: Iterable<string>) {
  return expect(suggestionList(input, options));
}

describe('suggestionList', () => {
  it('Returns results when input is empty', () => {
    expectSuggestions('', ['a']).to.deep.equal(['a']);
  });

  it('Returns empty array when there are no options', () => {
    expectSuggestions('input', []).to.deep.equal([]);
  });

  it('Reads each candidate name before requesting the next candidate', () => {
    function* candidates() {
      const candidate = { name: 'grey' };
      yield candidate;
      candidate.name = 'gray';
      yield candidate;
    }

    expect(suggestionList('gray', candidates())).to.deep.equal([
      'gray',
      'grey',
    ]);
  });

  it('Accepts an iterable of names', () => {
    const options = new Set(['grey', 'gray']);
    expectSuggestions('grey', options).to.deep.equal(['grey', 'gray']);
  });

  it('Returns options with small lexical distance', () => {
    expectSuggestions('greenish', ['green']).to.deep.equal(['green']);
    expectSuggestions('green', ['greenish']).to.deep.equal(['greenish']);
  });

  it('Rejects options with distance that exceeds threshold', () => {
    // spell-checker:disable
    expectSuggestions('aaaa', ['aaab']).to.deep.equal(['aaab']);
    expectSuggestions('aaaa', ['aabb']).to.deep.equal(['aabb']);
    expectSuggestions('aaaa', ['abbb']).to.deep.equal([]);
    // spell-checker:enable

    expectSuggestions('ab', ['ca']).to.deep.equal([]);
  });

  it('Skips reading character codes when every option fails the length check', (t) => {
    const charCodeAt = t.mock.method(String.prototype, 'charCodeAt');
    const suggestions = suggestionList('green', ['a', 'watermelon']);
    const calls = charCodeAt.mock.callCount();
    charCodeAt.mock.restore();

    expect(suggestions).to.deep.equal([]);
    expect(calls).to.equal(0);
  });

  it('Uses lowercase lengths when a character expands', () => {
    const uppercase = '\u0130\u0130\u0130';
    const lowercaseWithSuffix = 'i\u0307i\u0307i\u0307s';
    expectSuggestions(uppercase, [lowercaseWithSuffix]).to.deep.equal([
      lowercaseWithSuffix,
    ]);
    expectSuggestions(lowercaseWithSuffix, [uppercase]).to.deep.equal([
      uppercase,
    ]);
  });

  it('Returns options with different case', () => {
    // cSpell:ignore verylongstring
    expectSuggestions('verylongstring', ['VERYLONGSTRING']).to.deep.equal([
      'VERYLONGSTRING',
    ]);

    expectSuggestions('VERYLONGSTRING', ['verylongstring']).to.deep.equal([
      'verylongstring',
    ]);

    expectSuggestions('VERYLONGSTRING', ['VeryLongString']).to.deep.equal([
      'VeryLongString',
    ]);
  });

  it('Returns options with transpositions', () => {
    expectSuggestions('agr', ['arg']).to.deep.equal(['arg']);
    expectSuggestions('214365879', ['123456789']).to.deep.equal(['123456789']);
  });

  it('Returns options sorted based on lexical distance', () => {
    expectSuggestions('abc', ['a', 'ab', 'abc']).to.deep.equal([
      'abc',
      'ab',
      'a',
    ]);

    expectSuggestions('GraphQl', [
      'graphics',
      'SQL',
      'GraphQL',
      'quarks',
      'mark',
    ]).to.deep.equal(['GraphQL', 'graphics']);
  });

  it('Returns options with the same lexical distance sorted naturally', () => {
    expectSuggestions('a', ['az', 'ax', 'ay']).to.deep.equal([
      'ax',
      'ay',
      'az',
    ]);

    expectSuggestions('boo', ['moo', 'foo', 'zoo']).to.deep.equal([
      'foo',
      'moo',
      'zoo',
    ]);

    expectSuggestions('abc', ['a1', 'a12', 'a2']).to.deep.equal([
      'a1',
      'a2',
      'a12',
    ]);
  });

  it('Returns options sorted first by lexical distance then naturally', () => {
    // cSpell:ignore csutomer, stomer
    expectSuggestions('csutomer', [
      'store',
      'customer',
      'stomer',
      'some',
      'more',
    ]).to.deep.equal(['customer', 'stomer', 'some', 'store']);
  });
});
