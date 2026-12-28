import { SuggestionBudget } from "../jsutils/suggestionList.mjs";
import { AsyncWorkTracker } from "./AsyncWorkTracker.mjs";
import { createSubfieldCollector } from "./collectFields.mjs";
export function createSharedExecutionContext(getAbortSignal) {
    const asyncWorkTracker = new AsyncWorkTracker();
    const suggestionBudget = new SuggestionBudget();
    let resolveInfoHelpers;
    const promiseAll = (values) => asyncWorkTracker.promiseAllTrackOnReject(values);
    const getAsyncHelpers = () => (resolveInfoHelpers ??= {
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
//# sourceMappingURL=createSharedExecutionContext.mjs.map