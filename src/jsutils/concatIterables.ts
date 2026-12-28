/**
 * Yields the values of each iterable in order.
 * @internal
 */
export function* concatIterables<T>(
  ...iterables: ReadonlyArray<Iterable<T>>
): Generator<T> {
  for (const iterable of iterables) {
    yield* iterable;
  }
}
