import type { ObjMap } from '../jsutils/ObjMap.ts';

import type { IncrementalWork } from './incremental/IncrementalExecutor.ts';
import { IncrementalExecutor } from './incremental/IncrementalExecutor.ts';

/** @internal */
export const SYNC_EXECUTION_ERROR =
  'GraphQL execution failed to complete synchronously.';

/** @internal */
export class SynchronousExecutor extends IncrementalExecutor<never> {
  override buildIncrementalResponse(
    data: ObjMap<unknown>,
    work: IncrementalWork,
  ): never {
    // A caller that aborted during synchronous execution receives the partial
    // result in its abort error. A promised root was discarded by executeSync.
    if (this.aborted && this.abortResultPromise === undefined) {
      throw this.createAbortedExecutionError(
        super.buildIncrementalResponse(data, work),
      );
    }
    const reason = new Error(SYNC_EXECUTION_ERROR);
    this.abort(reason);
    this.getFinishSharedExecution()();
    throw reason;
  }
}
