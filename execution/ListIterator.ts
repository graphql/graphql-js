/** @internal */
export type ListIterator =
  | {
      handle: Iterator<unknown>;
      isAsync?: never;
    }
  | {
      handle: AsyncIterator<unknown>;
      isAsync: true;
    };
