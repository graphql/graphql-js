import { SuggestionBudget } from "../jsutils/suggestionList.mjs";
import type { GraphQLResolveInfoHelpers } from "../type/index.mjs";
import { AsyncWorkTracker } from "./AsyncWorkTracker.mjs";
import type { SubfieldCollector } from "./collectFields.mjs";
/** @internal */
export interface SharedExecutionContext {
    asyncWorkTracker: AsyncWorkTracker;
    suggestionBudget: SuggestionBudget;
    collectSubfields: SubfieldCollector;
    getAbortSignal: () => AbortSignal | undefined;
    getAsyncHelpers: () => GraphQLResolveInfoHelpers;
    promiseAll: <T>(values: ReadonlyArray<PromiseLike<T> | T>) => Promise<Array<T>>;
}
/** @internal */
export declare function createSharedExecutionContext(getAbortSignal: () => AbortSignal | undefined): SharedExecutionContext;
