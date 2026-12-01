import type { ObjMap } from "../jsutils/ObjMap.mjs";
import type { IncrementalWork } from "./incremental/IncrementalExecutor.mjs";
import { IncrementalExecutor } from "./incremental/IncrementalExecutor.mjs";
/** @internal */
export declare const SYNC_EXECUTION_ERROR = "GraphQL execution failed to complete synchronously.";
/** @internal */
export declare class SynchronousExecutor extends IncrementalExecutor<never> {
    buildIncrementalResponse(data: ObjMap<unknown>, work: IncrementalWork): never;
}
