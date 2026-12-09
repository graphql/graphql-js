import { SuggestionBudget } from '../jsutils/suggestionList.ts';

import type { GraphQLResolveInfoHelpers } from '../type/index.ts';

import { AsyncWorkTracker } from './AsyncWorkTracker.ts';
import type { SubfieldCollector } from './collectFields.ts';
import { createSubfieldCollector } from './collectFields.ts';

/** @internal */
export interface SharedExecutionContext {
  asyncWorkTracker: AsyncWorkTracker;
  suggestionBudget: SuggestionBudget;
  collectSubfields: SubfieldCollector;
  getAbortSignal: () => AbortSignal | undefined;
  getAsyncHelpers: () => GraphQLResolveInfoHelpers;
  promiseAll: <T>(
    values: ReadonlyArray<PromiseLike<T> | T>,
  ) => Promise<Array<T>>;
}

/** @internal */
export function createSharedExecutionContext(
  getAbortSignal: () => AbortSignal | undefined,
): SharedExecutionContext {
  const asyncWorkTracker = new AsyncWorkTracker();
  const suggestionBudget = new SuggestionBudget();
  let resolveInfoHelpers: GraphQLResolveInfoHelpers | undefined;

  const promiseAll = <T>(
    values: ReadonlyArray<PromiseLike<T> | T>,
  ): Promise<Array<T>> => asyncWorkTracker.promiseAllTrackOnReject(values);

  const getAsyncHelpers = (): GraphQLResolveInfoHelpers =>
    (resolveInfoHelpers ??= {
      promiseAll: (values) => asyncWorkTracker.promiseAll(values),
      track: (maybePromises) => asyncWorkTracker.addValues(maybePromises),
    });

  return {
    asyncWorkTracker,
    suggestionBudget,
    collectSubfields: createSubfieldCollector(suggestionBudget),
    getAbortSignal,
    getAsyncHelpers,
    promiseAll,
  };
}
