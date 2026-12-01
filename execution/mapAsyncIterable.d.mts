import type { PromiseOrValue } from "../jsutils/PromiseOrValue.mjs";
/**
 * Given an AsyncIterable and a callback function, return an AsyncIterator
 * which produces values mapped via calling the callback function.
 *
 * @internal
 */
export declare function mapAsyncIterable<T, U>(iterable: AsyncGenerator<T> | AsyncIterable<T>, mapFn: (value: T) => PromiseOrValue<U>, abortSignal?: AbortSignal): AsyncGenerator<U, void, void>;
