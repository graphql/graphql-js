/**
 * Iterates over an object's own enumerable string keys.
 * @internal
 */
export function* enumerableKeys(obj: object): Generator<string> {
  for (const key in obj) {
    if (Object.hasOwn(obj, key)) {
      yield key;
    }
  }
}
