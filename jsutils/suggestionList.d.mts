/** @internal */
export declare const DEFAULT_SUGGESTION_BUDGET = 10000000;
/**
 * Limits the work spent scanning names, computing edit distances, and
 * sorting candidates across error suggestions.
 * @internal
 */
export declare class SuggestionBudget {
    private remaining;
    constructor(limit?: number);
    get exhausted(): boolean;
    spend(units: number): void;
}
/**
 * Given an invalid input string and a list of valid options, returns a filtered
 * list of valid options sorted based on their similarity with the input.
 *
 * @internal
 */
export declare function suggestionList(input: string, options: Iterable<string | {
    name: string;
}>, budget?: SuggestionBudget): Array<string>;
/**
 * Returns no suggestions if the budget runs out before the list is complete.
 * @internal
 */
export declare function withSuggestionBudget(budget: SuggestionBudget, getSuggestions: () => Array<string>): Array<string>;
