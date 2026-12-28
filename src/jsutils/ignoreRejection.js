import isPromise from './isPromise';

/** @internal */
export default function ignoreRejection(value: mixed): void {
  try {
    if (isPromise(value)) {
      value.then(undefined, () => undefined);
    }
  } catch (_error) {
    // Discarded work must preserve the original outcome.
  }
}
