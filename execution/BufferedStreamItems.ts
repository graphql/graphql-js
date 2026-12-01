import { isAsyncIterable } from '../jsutils/isAsyncIterable.ts';
import { isIterableObject } from '../jsutils/isIterableObject.ts';
import { isPromiseLike } from '../jsutils/isPromise.ts';
import { toError } from '../jsutils/toError.ts';
import type { GraphQLOutputType } from '../type/definition.ts';
import { getNullableType, isListType } from '../type/definition.ts';
import type { AsyncWorkTracker } from './AsyncWorkTracker.ts';
/**
 * Read a finite synchronous source once so promises are observed before
 * delivery. Replay an iteration failure after the items it followed.
 * @internal
 */
export class BufferedStreamItems implements IterableIterator<unknown> {
  readonly items: Array<unknown> = [];
  readonly discardItem?: (value: unknown) => void;
  failure:
    | {
        error: unknown;
      }
    | undefined;
  constructor(
    iterator: Iterator<unknown>,
    itemType: GraphQLOutputType,
    tracker: AsyncWorkTracker,
  ) {
    const nullable = getNullableType(itemType);
    let bufferList: ((value: unknown) => unknown) | undefined;
    if (isListType(nullable)) {
      bufferList = (value) => bufferNestedList(value, nullable.ofType, tracker);
      this.discardItem = (value) => tracker.collectListValue(value, itemType);
    }
    try {
      while (true) {
        const iteration = iterator.next();
        if (iteration.done) {
          break;
        }
        const value = iteration.value;
        try {
          if (isPromiseLike(value)) {
            const pending = bufferList ? value.then(bufferList) : value;
            tracker.add(pending);
            this.items.push(pending);
          } else {
            this.items.push(bufferList ? bufferList(value) : value);
          }
        } catch (error) {
          this.items.push(toError(error));
        }
      }
    } catch (error) {
      tracker.closeIterator(iterator);
      this.failure = { error };
    }
    // Popping releases resolver values as the stream delivers them.
    this.items.reverse();
  }
  [Symbol.iterator](): this {
    return this;
  }
  next(): IteratorResult<unknown> {
    if (this.items.length > 0) {
      return { done: false, value: this.items.pop() };
    }
    if (this.failure) {
      const { error } = this.failure;
      this.failure = undefined;
      throw error;
    }
    return { done: true, value: undefined };
  }
  return(): IteratorReturnResult<undefined> {
    // Only nested lists can contain async iterators that still need closing.
    if (this.discardItem) {
      while (this.items.length > 0) {
        this.discardItem(this.items.pop());
      }
    } else {
      this.items.length = 0;
    }
    this.failure = undefined;
    return { done: true, value: undefined };
  }
}
function bufferNestedList(
  value: unknown,
  itemType: GraphQLOutputType,
  tracker: AsyncWorkTracker,
): unknown {
  if (
    value instanceof Error ||
    isAsyncIterable(value) ||
    !isIterableObject(value)
  ) {
    return value;
  }
  return new BufferedStreamItems(value[Symbol.iterator](), itemType, tracker);
}
