"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SynchronousExecutor = exports.SYNC_EXECUTION_ERROR = void 0;
const IncrementalExecutor_ts_1 = require("./incremental/IncrementalExecutor.js");
exports.SYNC_EXECUTION_ERROR = 'GraphQL execution failed to complete synchronously.';
class SynchronousExecutor extends IncrementalExecutor_ts_1.IncrementalExecutor {
    buildIncrementalResponse(data, work) {
        if (this.aborted && this.abortResultPromise === undefined) {
            throw this.createAbortedExecutionError(super.buildIncrementalResponse(data, work));
        }
        const reason = new Error(exports.SYNC_EXECUTION_ERROR);
        this.abort(reason);
        this.getFinishSharedExecution()();
        throw reason;
    }
}
exports.SynchronousExecutor = SynchronousExecutor;
//# sourceMappingURL=SynchronousExecutor.js.map