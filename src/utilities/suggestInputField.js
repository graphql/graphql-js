import didYouMean from '../jsutils/didYouMean';
import { forEachKey } from '../jsutils/forEachKey';
import type { ReadOnlyObjMapLike } from '../jsutils/ObjMap';
import type { SuggestionBudget } from '../jsutils/suggestionList';
import suggestionList from '../jsutils/suggestionList';

/** @internal */
export function suggestInputField(
  fields: ReadOnlyObjMapLike<mixed>,
  fieldName: string,
  hideSuggestions: ?boolean,
  budget?: SuggestionBudget,
): string {
  return hideSuggestions === true
    ? ''
    : didYouMean(
        suggestionList(fieldName, (add) => forEachKey(fields, add), budget),
      );
}
