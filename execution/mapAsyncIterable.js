"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mapAsyncIterable = mapAsyncIterable;
const ignoreRejection_ts_1 = require("../jsutils/ignoreRejection.js");
const cancellablePromise_ts_1 = require("./cancellablePromise.js");
const returnIteratorCatchingErrors_ts_1 = require("./returnIteratorCatchingErrors.js");
const withConcurrentAbruptClose_ts_1 = require("./withConcurrentAbruptClose.js");
function mapAsyncIterable(iterable, mapFn, abortSignal) {
    const iterator = iterable[Symbol.asyncIterator]();
    let closed = false;
    const generator = (0, withConcurrentAbruptClose_ts_1.withConcurrentAbruptClose)(map(), close, (reason) => close(true, reason));
    if (!abortSignal) {
        return generator;
    }
    let aborted = false;
    if (abortSignal.aborted) {
        abort();
    }
    else {
        abortSignal.addEventListener('abort', abort);
    }
    return {
        ...generator,
        next() {
            const result = generator.next();
            return closed && !aborted
                ? result
                : (0, cancellablePromise_ts_1.cancellablePromise)(result, abortSignal);
        },
    };
    function abort() {
        aborted = true;
        (0, ignoreRejection_ts_1.ignoreRejection)(generator.return());
    }
    async function* map() {
        try {
            while (!closed) {
                const iteration = await iterator.next();
                if (iteration.done) {
                    finish();
                    return;
                }
                if (closed) {
                    (0, ignoreRejection_ts_1.ignoreRejection)(iteration.value);
                    return;
                }
                yield mapFn(iteration.value);
            }
        }
        catch (error) {
            await close();
            throw error;
        }
    }
    async function close(throwing = false, reason) {
        if (closed) {
            return;
        }
        finish();
        const thrown = throwing ? iterator.throw?.(reason) : undefined;
        if (thrown !== undefined) {
            const iteration = await thrown;
            if (iteration.done) {
                return;
            }
            (0, ignoreRejection_ts_1.ignoreRejection)(iteration.value);
        }
        await (0, returnIteratorCatchingErrors_ts_1.returnIteratorCatchingErrors)(iterator);
    }
    function finish() {
        closed = true;
        abortSignal?.removeEventListener('abort', abort);
    }
}
//# sourceMappingURL=mapAsyncIterable.js.map