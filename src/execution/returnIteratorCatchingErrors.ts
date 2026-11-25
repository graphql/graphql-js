/** @internal */
export async function returnIteratorCatchingErrors(
  iterator: Iterator<unknown> | AsyncIterator<unknown>,
): Promise<void> {
  try {
    await iterator.return?.();
  } catch {
    // ignore errors
  }
}
