import { ignoreRejection } from "../../jsutils/ignoreRejection.mjs";
import { mapAsyncIterable } from "../mapAsyncIterable.mjs";
import { withConcurrentAbruptClose } from "../withConcurrentAbruptClose.mjs";
export function createSubsequentResults(workQueue, handleBatch, onFinished, abortSignal) {
    let finished = false;
    const results = withConcurrentAbruptClose(mapAsyncIterable(workQueue.events, (batch) => {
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
        ignoreRejection(workQueue.abort(reason));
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
//# sourceMappingURL=createSubsequentResults.mjs.map