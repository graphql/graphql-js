import { expect } from 'chai';
import { describe, it } from 'mocha';

import suggestionList, { SuggestionBudget } from '../suggestionList';

function expectSuggestions(input: string, options: Array<string>) {
  return expect(suggestionList(input, options));
}

describe('suggestionList', () => {
  it('Returns results when input is empty', () => {
    expectSuggestions('', ['a']).to.deep.equal(['a']);
  });

  it('Returns empty array when there are no options', () => {
    expectSuggestions('input', []).to.deep.equal([]);
  });

  it('Ranks names provided by a candidate callback', () => {
    expect(
      suggestionList('blue', (add) => add({ name: 'Blue' })),
    ).to.deep.equal(['Blue']);
  });

  it('Returns options with small lexical distance', () => {
    expectSuggestions('greenish', ['green']).to.deep.equal(['green']);
    expectSuggestions('green', ['greenish']).to.deep.equal(['greenish']);
  });

  it('Rejects options with distance that exceeds threshold', () => {
    expectSuggestions('aaaa', ['aaab']).to.deep.equal(['aaab']);
    expectSuggestions('aaaa', ['aabb']).to.deep.equal(['aabb']);
    expectSuggestions('aaaa', ['abbb']).to.deep.equal([]);

    expectSuggestions('ab', ['ca']).to.deep.equal([]);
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
  });

  it('Returns options with the same lexical distance sorted lexicographically', () => {
    expectSuggestions('a', ['az', 'ax', 'ay']).to.deep.equal([
      'ax',
      'ay',
      'az',
    ]);
  });

  describe('with a suggestion budget', () => {
    it('Propagates errors from a suggestion candidate source', () => {
      const error = new Error('Cannot enumerate candidates');
      expect(() =>
        suggestionList('name', () => {
          throw error;
        }),
      ).to.throw(error);
    });

    it('Shares the budget and omits incomplete rankings', () => {
      const budget = new SuggestionBudget(5);
      expect(suggestionList('a', ['a'], budget)).to.deep.equal(['a']);
      expect(suggestionList('b', ['b'], budget)).to.deep.equal([]);
      expect(suggestionList('a', ['a'], budget)).to.deep.equal([]);
      expect(suggestionList('a', ['a'])).to.deep.equal(['a']);
    });

    it('Skips a distant name before computing edit distance', () => {
      const suggestions = suggestionList(
        'MergeRequestConnections',
        ['DependencyVulnerability', 'MergeRequestConnection'],
        new SuggestionBudget(900),
      );

      expect(suggestions).to.deep.equal(['MergeRequestConnection']);
    });
  });
});
