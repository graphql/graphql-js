import { isPromise } from './isPromise';

/** @internal */
export function ignoreRejection(value: unknown): void {
  try {
    if (isPromise(value)) {
      value.then(undefined, () => undefined);
    }
  } catch (_error) {
    // Discarded work must preserve the original outcome.
  }
}
