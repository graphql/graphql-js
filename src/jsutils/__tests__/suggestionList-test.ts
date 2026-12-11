import { describe, it } from 'node:test';

import { expect } from 'chai';

import { SuggestionBudget, suggestionList } from '../suggestionList.ts';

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

  describe('with a suggestion budget', () => {
    it('Returns a complete ranking that uses the exact budget', () => {
      const budget = new SuggestionBudget(3);

      expect(suggestionList('a', ['a'], budget)).to.deep.equal(['a']);
      expect(budget.exhausted).to.equal(true);
    });

    it('Discards partial rankings until the complete list fits the budget', () => {
      // Ranking "ab" and "ac" costs 18 units and comparing their distances costs 1.
      for (let limit = 0; limit < 19; ++limit) {
        const budget = new SuggestionBudget(limit);
        expect(suggestionList('ab', ['ab', 'ac'], budget)).to.deep.equal([]);
      }

      const budget = new SuggestionBudget(19);
      expect(suggestionList('ab', ['ab', 'ac'], budget)).to.deep.equal([
        'ab',
        'ac',
      ]);
      expect(budget.exhausted).to.equal(true);
    });

    it('Propagates an error from the candidate iterator', () => {
      const error = new Error('Suggestion budget exceeded');
      function* options(): Generator<string> {
        yield 'a';
        throw error;
      }

      expect(() => suggestionList('a', options())).to.throw(error);
    });

    it('Skips later lookups that share an exhausted budget', () => {
      const budget = new SuggestionBudget(3);
      suggestionList('a', ['a'], budget);

      expect(suggestionList('a', ['a'], budget)).to.deep.equal([]);
      expectSuggestions('a', ['a']).to.deep.equal(['a']);
    });

    it('Skips the cost of lowercasing an input that is too long to match', () => {
      const budget = new SuggestionBudget(8);

      expect(suggestionList('watermelon', ['a'], budget)).to.deep.equal([]);
      expect(suggestionList('a', ['a'], budget)).to.deep.equal(['a']);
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
