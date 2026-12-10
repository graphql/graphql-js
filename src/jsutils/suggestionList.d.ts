/** @internal */
export class SuggestionBudget {
  constructor(limit?: number);
  isExhausted(): boolean;
  spend(units: number): void;
}

export const DEFAULT_SUGGESTION_BUDGET: number;

type Candidate = string | { readonly name: string };
export default function suggestionList(
  input: string,
  options:
    | ReadonlyArray<Candidate>
    | ((add: (candidate: Candidate) => void) => void),
  budget?: SuggestionBudget,
): Array<string>;

export function withSuggestionBudget(
  budget: SuggestionBudget,
  getSuggestions: () => Array<string>,
): Array<string>;
