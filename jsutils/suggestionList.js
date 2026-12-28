"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SuggestionBudget = exports.DEFAULT_SUGGESTION_BUDGET = void 0;
exports.suggestionList = suggestionList;
exports.withSuggestionBudget = withSuggestionBudget;
const naturalCompare_ts_1 = require("./naturalCompare.js");
const CHARACTER_BUCKETS = 32;
exports.DEFAULT_SUGGESTION_BUDGET = 10_000_000;
class SuggestionBudgetExceededError extends Error {
    constructor(budget) {
        super('Suggestion budget exceeded', { cause: budget });
        this.name = 'SuggestionBudgetExceededError';
    }
}
class SuggestionBudget {
    constructor(limit = exports.DEFAULT_SUGGESTION_BUDGET) {
        this.remaining = limit;
    }
    get exhausted() {
        return this.remaining <= 0;
    }
    spend(units) {
        if (units > this.remaining) {
            this.remaining = 0;
            throw new SuggestionBudgetExceededError(this);
        }
        this.remaining -= units;
    }
}
exports.SuggestionBudget = SuggestionBudget;
function suggestionList(input, options, budget = new SuggestionBudget()) {
    return withSuggestionBudget(budget, () => rankedSuggestions(input, options, budget));
}
function withSuggestionBudget(budget, getSuggestions) {
    if (budget.exhausted) {
        return [];
    }
    try {
        return getSuggestions();
    }
    catch (error) {
        if (!(error instanceof SuggestionBudgetExceededError) ||
            error.cause !== budget) {
            throw error;
        }
        return [];
    }
}
function rankedSuggestions(input, options, budget) {
    budget.spend(1);
    const optionsByDistance = Object.create(null);
    const lexicalDistance = new LexicalDistance(input);
    const threshold = Math.floor(input.length * 0.4) + 1;
    for (const candidate of options) {
        const option = typeof candidate === 'string' ? candidate : candidate.name;
        budget.spend(1 + option.length);
        const distance = lexicalDistance.measure(option, threshold, budget);
        if (distance !== undefined) {
            optionsByDistance[option] = distance;
        }
    }
    return Object.keys(optionsByDistance).sort((a, b) => {
        const distanceDiff = optionsByDistance[a] - optionsByDistance[b];
        budget.spend(distanceDiff === 0 ? 1 + a.length + b.length : 1);
        return distanceDiff !== 0 ? distanceDiff : (0, naturalCompare_ts_1.naturalCompare)(a, b);
    });
}
class LexicalDistance {
    constructor(input) {
        this._rows = [[], [], []];
        this._input = input;
    }
    measure(option, threshold, budget) {
        if (this._input === option) {
            return 0;
        }
        const optionLowerCase = option.toLowerCase();
        if (this._input.length - optionLowerCase.length > threshold) {
            return undefined;
        }
        if (this._inputLowerCase === undefined) {
            budget.spend(this._input.length);
            this._inputLowerCase = this._input.toLowerCase();
        }
        const inputLowerCase = this._inputLowerCase;
        if (inputLowerCase === optionLowerCase) {
            return 1;
        }
        if (Math.abs(inputLowerCase.length - optionLowerCase.length) > threshold) {
            return undefined;
        }
        if (inputLowerCase.length * optionLowerCase.length > CHARACTER_BUCKETS &&
            !this.hasEnoughMatchingCharacters(inputLowerCase, optionLowerCase, threshold, budget)) {
            return undefined;
        }
        budget.spend(Math.min(inputLowerCase.length, optionLowerCase.length) + 1);
        let a = stringToArray(optionLowerCase);
        let b = (this._inputArray ??= stringToArray(inputLowerCase));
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
                let currentCell = Math.min(upRow[j] + 1, currentRow[j - 1] + 1, upRow[j - 1] + cost);
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                    const doubleDiagonalCell = rows[(i - 2) % 3][j - 2];
                    currentCell = Math.min(currentCell, doubleDiagonalCell + 1);
                }
                if (currentCell < smallestCell) {
                    smallestCell = currentCell;
                }
                currentRow[j] = currentCell;
            }
            if (smallestCell > threshold) {
                return undefined;
            }
        }
        const distance = rows[aLength % 3][bLength];
        return distance <= threshold ? distance : undefined;
    }
    hasEnoughMatchingCharacters(input, option, threshold, budget) {
        let counts = this._characterCounts;
        if (counts === undefined) {
            budget.spend(2 * CHARACTER_BUCKETS + input.length);
            const inputCounts = new Array(CHARACTER_BUCKETS).fill(0);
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
        let minEdits = Math.max(0, input.length - option.length);
        for (let i = 0; i < option.length; i++) {
            const bucket = option.charCodeAt(i) % CHARACTER_BUCKETS;
            if (remaining[bucket] > 0) {
                remaining[bucket]--;
            }
            else {
                minEdits++;
                if (minEdits > threshold) {
                    return false;
                }
            }
        }
        return true;
    }
}
function stringToArray(str) {
    const strLength = str.length;
    const array = new Array(strLength);
    for (let i = 0; i < strLength; ++i) {
        array[i] = str.charCodeAt(i);
    }
    return array;
}
//# sourceMappingURL=suggestionList.js.map