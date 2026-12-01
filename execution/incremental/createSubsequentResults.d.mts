import type { PromiseOrValue } from "../../jsutils/PromiseOrValue.mjs";
/** @internal */
export declare function createSubsequentResults<T, U extends {
    hasNext: boolean;
}>(workQueue: {
    events: AsyncIterable<T>;
    abort: (reason: unknown) => PromiseOrValue<void>;
}, handleBatch: (batch: T) => U, onFinished: (reason?: unknown) => void, abortSignal: AbortSignal | undefined): AsyncGenerator<U, void, void>;
