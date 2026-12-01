import { IncrementalExecutor } from "./incremental/IncrementalExecutor.mjs";
export const SYNC_EXECUTION_ERROR = 'GraphQL execution failed to complete synchronously.';
export class SynchronousExecutor extends IncrementalExecutor {
    buildIncrementalResponse(data, work) {
        if (this.aborted && this.abortResultPromise === undefined) {
            throw this.createAbortedExecutionError(super.buildIncrementalResponse(data, work));
        }
        const reason = new Error(SYNC_EXECUTION_ERROR);
        this.abort(reason);
        this.getFinishSharedExecution()();
        throw reason;
    }
}
//# sourceMappingURL=SynchronousExecutor.mjs.map