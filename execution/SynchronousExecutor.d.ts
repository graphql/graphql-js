import type { ObjMap } from "../jsutils/ObjMap.js";
import type { IncrementalWork } from "./incremental/IncrementalExecutor.js";
import { IncrementalExecutor } from "./incremental/IncrementalExecutor.js";
/** @internal */
export declare const SYNC_EXECUTION_ERROR = "GraphQL execution failed to complete synchronously.";
/** @internal */
export declare class SynchronousExecutor extends IncrementalExecutor<never> {
    buildIncrementalResponse(data: ObjMap<unknown>, work: IncrementalWork): never;
}
