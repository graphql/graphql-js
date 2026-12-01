import { isPromiseLike } from './isPromise.ts';

/** @internal */
export function ignoreRejection(value: unknown): void {
  try {
    if (isPromiseLike(value)) {
      value.then(undefined, () => undefined);
    }
  } catch {
    // Discarded work must preserve the original outcome.
  }
}
