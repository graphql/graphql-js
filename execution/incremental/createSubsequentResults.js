"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSubsequentResults = createSubsequentResults;
const ignoreRejection_ts_1 = require("../../jsutils/ignoreRejection.js");
const mapAsyncIterable_ts_1 = require("../mapAsyncIterable.js");
const withConcurrentAbruptClose_ts_1 = require("../withConcurrentAbruptClose.js");
function createSubsequentResults(workQueue, handleBatch, onFinished, abortSignal) {
    let finished = false;
    const results = (0, withConcurrentAbruptClose_ts_1.withConcurrentAbruptClose)((0, mapAsyncIterable_ts_1.mapAsyncIterable)(workQueue.events, (batch) => {
        const result = handleBatch(batch);
        if (!result.hasNext) {
            finish();
        }
        return result;
    }), finish);
    if (abortSignal?.aborted) {
        abort();
    }
    else {
        abortSignal?.addEventListener('abort', abort);
    }
    return results;
    function abort() {
        const reason = abortSignal?.reason;
        (0, ignoreRejection_ts_1.ignoreRejection)(workQueue.abort(reason));
        finish(reason);
    }
    function finish(reason) {
        if (finished) {
            return;
        }
        finished = true;
        abortSignal?.removeEventListener('abort', abort);
        onFinished(reason);
    }
}
//# sourceMappingURL=createSubsequentResults.js.map