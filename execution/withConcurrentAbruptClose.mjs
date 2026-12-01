import { ignoreRejection } from "../jsutils/ignoreRejection.mjs";
import { isPromiseLike } from "../jsutils/isPromise.mjs";
import { promiseWithResolvers } from "../jsutils/promiseWithResolvers.mjs";
const asyncDispose = Symbol.asyncDispose ?? Symbol.for('Symbol.asyncDispose');
export function withConcurrentAbruptClose(generator, beforeReturn, beforeThrow = beforeReturn) {
    let completed = false;
    let cleanup;
    const runAbruptCloseFn = (fn) => {
        if (completed || cleanup) {
            return cleanup;
        }
        const { promise, resolve } = promiseWithResolvers();
        cleanup = promise.then(() => undefined);
        resolve(ignoreErrors(fn));
        return promise;
    };
    return {
        [Symbol.asyncIterator]() {
            return this;
        },
        next() {
            const result = cleanup
                ? cleanup.then(() => generator.next())
                : generator.next();
            ignoreRejection(result.then((iteration) => {
                if (iteration.done) {
                    completed = true;
                }
            }));
            return result;
        },
        async return() {
            await runAbruptCloseFn(beforeReturn);
            return generator.return();
        },
        async throw(error) {
            await runAbruptCloseFn(() => beforeThrow(error));
            return generator.throw(error);
        },
        async [asyncDispose]() {
            await runAbruptCloseFn(beforeReturn);
            if (typeof generator[asyncDispose] === 'function') {
                await generator[asyncDispose]();
            }
            else {
                await generator.return();
            }
        },
    };
}
function ignoreErrors(fn) {
    try {
        const result = fn();
        if (isPromiseLike(result)) {
            return result.then(undefined, () => {
            });
        }
    }
    catch {
    }
}
//# sourceMappingURL=withConcurrentAbruptClose.mjs.map