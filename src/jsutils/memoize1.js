/**
 * Memoizes the provided one-argument function.
 *
 * @internal
 */
export default function memoize1<A1: { ... } | $ReadOnlyArray<mixed>, R: mixed>(
  fn: (A1) => R,
): (A1) => R {
  let cache0;

  return function memoized(a1) {
    if (cache0 === undefined) {
      cache0 = new WeakMap();
    }

    let fnResult = cache0.get(a1);
    if (fnResult === undefined) {
      fnResult = fn(a1);
      cache0.set(a1, fnResult);
    }

    return fnResult;
  };
}
