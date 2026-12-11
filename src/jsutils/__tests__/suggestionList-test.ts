import { expect } from 'chai';
import { describe, it } from 'mocha';

import { SuggestionBudget, suggestionList } from '../suggestionList';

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
    it('Shares the budget and omits incomplete rankings', () => {
      const budget = new SuggestionBudget(5);
      expect(suggestionList('a', ['a'], budget)).to.deep.equal(['a']);
      expect(suggestionList('b', ['b'], budget)).to.deep.equal([]);
      expect(suggestionList('a', ['a'], budget)).to.deep.equal([]);
      expect(suggestionList('a', ['a'])).to.deep.equal(['a']);
    });

    it('Propagates an error from the candidate iterator', () => {
      const error = new Error('Suggestion budget exceeded');
      function* options(): Generator<string> {
        yield 'a';
        throw error;
      }

      expect(() => suggestionList('a', options())).to.throw(error);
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
