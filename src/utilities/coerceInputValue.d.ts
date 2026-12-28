import { Path } from '../jsutils/Path';
import { SuggestionBudget } from '../jsutils/suggestionList';

import { GraphQLInputType } from '../type/definition';
import { GraphQLError } from '../error/GraphQLError';

type OnErrorCB = (
  path: ReadonlyArray<string | number>,
  invalidValue: any,
  error: GraphQLError,
) => void;

/**
 * Coerces a JavaScript value given a GraphQL Input Type.
 */
export function coerceInputValue(
  inputValue: any,
  type: GraphQLInputType,
  onError?: OnErrorCB,
  hideSuggestions?: boolean | null,
): any;

/** @internal */
export function coerceInputValueImpl(
  inputValue: any,
  type: GraphQLInputType,
  onError: OnErrorCB,
  path: Path | undefined,
  hideSuggestions: boolean | null | undefined,
  suggestionBudget: SuggestionBudget,
): any;
