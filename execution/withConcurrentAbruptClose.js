"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withConcurrentAbruptClose = withConcurrentAbruptClose;
const ignoreRejection_ts_1 = require("../jsutils/ignoreRejection.js");
const isPromise_ts_1 = require("../jsutils/isPromise.js");
const promiseWithResolvers_ts_1 = require("../jsutils/promiseWithResolvers.js");
const asyncDispose = Symbol.asyncDispose ?? Symbol.for('Symbol.asyncDispose');
function withConcurrentAbruptClose(generator, beforeReturn, beforeThrow = beforeReturn) {
    let completed = false;
    let cleanup;
    const runAbruptCloseFn = (fn) => {
        if (completed || cleanup) {
            return cleanup;
        }
        const { promise, resolve } = (0, promiseWithResolvers_ts_1.promiseWithResolvers)();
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
            (0, ignoreRejection_ts_1.ignoreRejection)(result.then((iteration) => {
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
        if ((0, isPromise_ts_1.isPromiseLike)(result)) {
            return result.then(undefined, () => {
            });
        }
    }
    catch {
    }
}
//# sourceMappingURL=withConcurrentAbruptClose.js.map