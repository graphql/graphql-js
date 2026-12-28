import { didYouMean } from '../jsutils/didYouMean';
import { enumerableKeys } from '../jsutils/enumerableKeys';
import type { Maybe } from '../jsutils/Maybe';
import type { ReadOnlyObjMap } from '../jsutils/ObjMap';
import { suggestionList } from '../jsutils/suggestionList';

/** @internal */
export function suggestInputField(
  fields: ReadOnlyObjMap<unknown>,
  fieldName: string,
  hideSuggestions: Maybe<boolean>,
): string {
  return hideSuggestions
    ? ''
    : didYouMean(suggestionList(fieldName, enumerableKeys(fields)));
}
