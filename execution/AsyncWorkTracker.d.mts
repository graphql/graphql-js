import type { PromiseWithResolvers } from "../jsutils/promiseWithResolvers.mjs";
import type { GraphQLOutputType } from "../type/definition.mjs";
/** @internal */
export declare class AsyncWorkTracker {
    pendingAsyncWorkCount: number;
    idle: PromiseWithResolvers<undefined> | undefined;
    add(promiseLike: PromiseLike<unknown>): void;
    addValues(values: Iterable<unknown>): void;
    run<T>(fn: () => T): T;
    retain(): () => void;
    wait(): Promise<void> | void;
    promiseAll<T>(values: ReadonlyArray<PromiseLike<T> | T>): Promise<Array<T>>;
    promiseAllTrackOnReject<T>(values: Iterable<PromiseLike<T> | T>, trackOnReject?: Iterable<unknown>): Promise<Array<T>>;
    collectListValue(value: unknown, type: GraphQLOutputType): void;
    /**
     * Observe promises yielded by the rest of a synchronous iterator.
     * @internal
     */
    collectIteratorPromises(iterator: Iterator<unknown>, itemType: GraphQLOutputType): void;
    closeIterator(iterator: Iterator<unknown> | AsyncIterator<unknown>): void;
    release: () => void;
    private waitForPendingAsyncWork;
}
