"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSharedExecutionContext = createSharedExecutionContext;
const suggestionList_ts_1 = require("../jsutils/suggestionList.js");
const AsyncWorkTracker_ts_1 = require("./AsyncWorkTracker.js");
const collectFields_ts_1 = require("./collectFields.js");
function createSharedExecutionContext(getAbortSignal) {
    const asyncWorkTracker = new AsyncWorkTracker_ts_1.AsyncWorkTracker();
    const suggestionBudget = new suggestionList_ts_1.SuggestionBudget();
    let resolveInfoHelpers;
    const promiseAll = (values) => asyncWorkTracker.promiseAllTrackOnReject(values);
    const getAsyncHelpers = () => (resolveInfoHelpers ??= {
        promiseAll: (values) => asyncWorkTracker.promiseAll(values),
        track: (maybePromises) => asyncWorkTracker.addValues(maybePromises),
    });
    return {
        asyncWorkTracker,
        suggestionBudget,
        collectSubfields: (0, collectFields_ts_1.createSubfieldCollector)(suggestionBudget),
        getAbortSignal,
        getAsyncHelpers,
        promiseAll,
    };
}
//# sourceMappingURL=createSharedExecutionContext.js.map