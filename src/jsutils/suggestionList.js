import naturalCompare from './naturalCompare';

const CHARACTER_BUCKETS = 32;

/** @internal */
export const DEFAULT_SUGGESTION_BUDGET = 10_000_000;

class SuggestionBudgetExceededError extends Error {
  budget: SuggestionBudget | void;
}

/**
 * Limits the work spent scanning names, computing edit distances, and
 * sorting candidates across error suggestions.
 * @internal
 */
export class SuggestionBudget {
  remaining: number;

  constructor(limit: number = DEFAULT_SUGGESTION_BUDGET) {
    this.remaining = limit;
  }

  isExhausted(): boolean {
    return this.remaining <= 0;
  }

  spend(units: number): void {
    if (units > this.remaining) {
      this.remaining = 0;
      const error = new SuggestionBudgetExceededError(
        'Suggestion budget exceeded',
      );
      error.name = 'SuggestionBudgetExceededError';
      error.budget = this;
      throw error;
    }
    this.remaining -= units;
  }
}

type Candidate = string | { +name: string, ... };
type Candidates =
  | $ReadOnlyArray<Candidate>
  | ((add: (candidate: Candidate) => void) => void);

/**
 * Given an invalid input string and a list of valid options, returns a filtered
 * list of valid options sorted based on their similarity with the input.
 *
 * @internal
 */
export default function suggestionList(
  input: string,
  options: Candidates,
  budget: SuggestionBudget = new SuggestionBudget(),
): Array<string> {
  return withSuggestionBudget(budget, () =>
    rankedSuggestions(input, options, budget),
  );
}

/**
 * Returns no suggestions if the budget runs out before the list is complete.
 * @internal
 */
export function withSuggestionBudget(
  budget: SuggestionBudget,
  getSuggestions: () => Array<string>,
): Array<string> {
  if (budget.isExhausted()) {
    return [];
  }
  try {
    return getSuggestions();
  } catch (error) {
    if (
      !(error instanceof SuggestionBudgetExceededError) ||
      error.budget !== budget
    ) {
      throw error;
    }
    return [];
  }
}

function rankedSuggestions(
  input: string,
  options: Candidates,
  budget: SuggestionBudget,
): Array<string> {
  budget.spend(1);
  const optionsByDistance = Object.create(null);
  const lexicalDistance = new LexicalDistance(input);

  const threshold = Math.floor(input.length * 0.4) + 1;
  const add = (candidate: Candidate) => {
    const option = typeof candidate === 'string' ? candidate : candidate.name;
    budget.spend(1 + option.length);
    const distance = lexicalDistance.measure(option, threshold, budget);
    if (distance !== undefined) {
      optionsByDistance[option] = distance;
    }
  };
  if (typeof options === 'function') {
    options(add);
  } else {
    for (const candidate of options) {
      add(candidate);
    }
  }

  return Object.keys(optionsByDistance).sort((a, b) => {
    const distanceDiff = optionsByDistance[a] - optionsByDistance[b];
    budget.spend(distanceDiff === 0 ? 1 + a.length + b.length : 1);
    return distanceDiff !== 0 ? distanceDiff : naturalCompare(a, b);
  });
}

/**
 * Computes the lexical distance between strings A and B.
 *
 * The "distance" between two strings is given by counting the minimum number
 * of edits needed to transform string A into string B. An edit can be an
 * insertion, deletion, or substitution of a single character, or a swap of two
 * adjacent characters.
 *
 * Includes a custom alteration from Damerau-Levenshtein to treat case changes
 * as a single edit which helps identify mis-cased values with an edit distance
 * of 1.
 *
 * This distance can be useful for detecting typos in input or sorting
 *
 * @internal
 */
class LexicalDistance {
  _input: string;
  _inputLowerCase: string | void;
  _inputArray: Array<number> | void;
  _characterCounts: {|
    inputCounts: Array<number>,
    remaining: Array<number>,
  |} | void;

  _rows: [Array<number>, Array<number>, Array<number>];

  constructor(input: string) {
    this._input = input;
    this._rows = [[], [], []];
  }

  measure(
    option: string,
    threshold: number,
    budget: SuggestionBudget,
  ): number | void {
    if (this._input === option) {
      return 0;
    }

    const optionLowerCase = option.toLowerCase();

    // The lowercase input cannot be shorter than the original.
    if (this._input.length - optionLowerCase.length > threshold) {
      return undefined;
    }

    if (this._inputLowerCase === undefined) {
      budget.spend(this._input.length);
      this._inputLowerCase = this._input.toLowerCase();
    }
    const inputLowerCase = this._inputLowerCase;
    // Any case change counts as a single edit
    if (inputLowerCase === optionLowerCase) {
      return 1;
    }

    // Now check both directions. The lowercase input can be longer (e.g. U+0130).
    if (Math.abs(inputLowerCase.length - optionLowerCase.length) > threshold) {
      return undefined;
    }

    // For small matrices, skip the character count check. Copying the counts
    // can cost more than computing the edit distance directly.
    if (
      inputLowerCase.length * optionLowerCase.length > CHARACTER_BUCKETS &&
      !this.hasEnoughMatchingCharacters(
        inputLowerCase,
        optionLowerCase,
        threshold,
        budget,
      )
    ) {
      return undefined;
    }

    budget.spend(Math.min(inputLowerCase.length, optionLowerCase.length) + 1);
    let a = stringToArray(optionLowerCase);
    let b =
      this._inputArray ?? (this._inputArray = stringToArray(inputLowerCase));

    if (a.length < b.length) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    const aLength = a.length;
    const bLength = b.length;

    const rows = this._rows;
    for (let j = 0; j <= bLength; j++) {
      rows[0][j] = j;
    }

    for (let i = 1; i <= aLength; i++) {
      budget.spend(bLength + 1);
      const upRow = rows[(i - 1) % 3];
      const currentRow = rows[i % 3];

      let smallestCell = (currentRow[0] = i);
      for (let j = 1; j <= bLength; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;

        let currentCell = Math.min(
          upRow[j] + 1, // delete
          currentRow[j - 1] + 1, // insert
          upRow[j - 1] + cost, // substitute
        );

        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          // transposition
          const doubleDiagonalCell = rows[(i - 2) % 3][j - 2];
          currentCell = Math.min(currentCell, doubleDiagonalCell + 1);
        }

        if (currentCell < smallestCell) {
          smallestCell = currentCell;
        }

        currentRow[j] = currentCell;
      }

      // Early exit, since distance can't go smaller than smallest element of the previous row.
      if (smallestCell > threshold) {
        return undefined;
      }
    }

    const distance = rows[aLength % 3][bLength];
    return distance <= threshold ? distance : undefined;
  }

  hasEnoughMatchingCharacters(
    input: string,
    option: string,
    threshold: number,
    budget: SuggestionBudget,
  ): boolean {
    let counts = this._characterCounts;
    if (counts === undefined) {
      budget.spend(2 * CHARACTER_BUCKETS + input.length);
      const inputCounts: Array<number> = new Array(CHARACTER_BUCKETS).fill(0);
      // A collision can only make two strings appear to share more characters.
      for (let i = 0; i < input.length; i++) {
        inputCounts[input.charCodeAt(i) % CHARACTER_BUCKETS]++;
      }
      counts = { inputCounts, remaining: new Array(CHARACTER_BUCKETS) };
      this._characterCounts = counts;
    }

    budget.spend(CHARACTER_BUCKETS + option.length);
    const { inputCounts, remaining } = counts;
    for (let i = 0; i < CHARACTER_BUCKETS; i++) {
      remaining[i] = inputCounts[i];
    }

    // The excess input length requires deletions. Each unmatched option
    // character requires another edit, and transpositions preserve counts.
    let minEdits = Math.max(0, input.length - option.length);
    for (let i = 0; i < option.length; i++) {
      const bucket = option.charCodeAt(i) % CHARACTER_BUCKETS;
      if (remaining[bucket] > 0) {
        remaining[bucket]--;
      } else {
        minEdits++;
        if (minEdits > threshold) {
          return false;
        }
      }
    }
    return true;
  }
}

function stringToArray(str: string): Array<number> {
  const strLength = str.length;
  const array = new Array(strLength);
  for (let i = 0; i < strLength; ++i) {
    array[i] = str.charCodeAt(i);
  }
  return array;
}
