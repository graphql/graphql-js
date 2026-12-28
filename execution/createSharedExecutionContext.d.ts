import { SuggestionBudget } from "../jsutils/suggestionList.js";
import type { GraphQLResolveInfoHelpers } from "../type/index.js";
import { AsyncWorkTracker } from "./AsyncWorkTracker.js";
import type { SubfieldCollector } from "./collectFields.js";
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
