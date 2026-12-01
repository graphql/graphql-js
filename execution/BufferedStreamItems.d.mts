import type { GraphQLOutputType } from "../type/definition.mjs";
import type { AsyncWorkTracker } from "./AsyncWorkTracker.mjs";
/**
 * Read a finite synchronous source once so promises are observed before
 * delivery. Replay an iteration failure after the items it followed.
 * @internal
 */
export declare class BufferedStreamItems implements IterableIterator<unknown> {
    readonly items: Array<unknown>;
    readonly discardItem?: (value: unknown) => void;
    failure: {
        error: unknown;
    } | undefined;
    constructor(iterator: Iterator<unknown>, itemType: GraphQLOutputType, tracker: AsyncWorkTracker);
    [Symbol.iterator](): this;
    next(): IteratorResult<unknown>;
    return(): IteratorReturnResult<undefined>;
}
