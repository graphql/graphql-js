import type { PromiseOrValue } from "./PromiseOrValue.mjs";
/** @internal */
export interface PromiseWithResolvers<T> {
    promise: Promise<T>;
    resolve: (value: PromiseOrValue<T>) => void;
    reject: (reason?: unknown) => void;
}
/**
 * Based on Promise.withResolvers proposal
 * https://github.com/tc39/proposal-promise-with-resolvers
 *
 * @internal
 */
export declare function promiseWithResolvers<T>(): PromiseWithResolvers<T>;
