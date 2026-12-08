import type { ReadOnlyObjMapLike } from './ObjMap';

/** Visits an object's own enumerable string keys. @internal */
export function forEachKey(
  obj: ReadOnlyObjMapLike<mixed>,
  add: (key: string) => void,
): void {
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      add(key);
    }
  }
}
