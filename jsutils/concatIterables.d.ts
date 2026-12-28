/**
 * Yields the values of each iterable in order.
 * @internal
 */
export declare function concatIterables<T>(...iterables: ReadonlyArray<Iterable<T>>): Generator<T>;
