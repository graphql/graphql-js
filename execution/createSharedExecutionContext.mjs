import { AsyncWorkTracker } from "./AsyncWorkTracker.mjs";
export function createSharedExecutionContext(getAbortSignal) {
    const asyncWorkTracker = new AsyncWorkTracker();
    let resolveInfoHelpers;
    const promiseAll = (values) => asyncWorkTracker.promiseAllTrackOnReject(values);
    const getAsyncHelpers = () => (resolveInfoHelpers ??= {
        promiseAll: (values) => asyncWorkTracker.promiseAll(values),
        track: (maybePromises) => asyncWorkTracker.addValues(maybePromises),
    });
    return {
        asyncWorkTracker,
        getAbortSignal,
        getAsyncHelpers,
        promiseAll,
    };
}
//# sourceMappingURL=createSharedExecutionContext.mjs.map