/**
 * A first-in, first-out queue with amortized constant-time enqueue and dequeue.
 * @internal
 */
export class FifoQueue<T> {
  private _items: Array<T | undefined> = [];
  private _head = 0;

  get length(): number {
    return this._items.length - this._head;
  }

  push(value: T): void {
    this._items.push(value);
  }

  peek(): T | undefined {
    return this._items[this._head];
  }

  shift(): T | undefined {
    if (this._items.length <= 1) {
      return this._items.pop();
    }
    const value = this._items[this._head];
    this._items[this._head] = undefined;
    this._head++;
    // Compact only when at least as many items have been consumed as remain.
    if (this._head >= this.length) {
      this._items = this._items.slice(this._head);
      this._head = 0;
    }
    return value;
  }
}
