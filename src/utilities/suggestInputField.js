import didYouMean from '../jsutils/didYouMean';
import { forEachKey } from '../jsutils/forEachKey';
import type { ReadOnlyObjMapLike } from '../jsutils/ObjMap';
import suggestionList from '../jsutils/suggestionList';

/** @internal */
export function suggestInputField(
  fields: ReadOnlyObjMapLike<mixed>,
  fieldName: string,
  hideSuggestions: ?boolean,
): string {
  return hideSuggestions === true
    ? ''
    : didYouMean(suggestionList(fieldName, (add) => forEachKey(fields, add)));
}
