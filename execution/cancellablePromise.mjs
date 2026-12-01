import { promiseWithResolvers } from "../jsutils/promiseWithResolvers.mjs";
export function withCancellation(originalPromise) {
    const { promise, resolve, reject } = promiseWithResolvers();
    originalPromise.then(resolve, reject);
    return { promise, abort: reject };
}
export function cancellablePromise(promise, abortSignal) {
    const withAbort = withCancellation(promise);
    if (abortSignal.aborted) {
        withAbort.abort(abortSignal.reason);
        return withAbort.promise;
    }
    const onAbort = () => {
        abortSignal.removeEventListener('abort', onAbort);
        withAbort.abort(abortSignal.reason);
    };
    abortSignal.addEventListener('abort', onAbort);
    withAbort.promise.then(() => {
        abortSignal.removeEventListener('abort', onAbort);
    }, () => {
        abortSignal.removeEventListener('abort', onAbort);
    });
    return withAbort.promise;
}
//# sourceMappingURL=cancellablePromise.mjs.map