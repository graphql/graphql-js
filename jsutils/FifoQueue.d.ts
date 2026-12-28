/**
 * A first-in, first-out queue with amortized constant-time enqueue and dequeue.
 * @internal
 */
export declare class FifoQueue<T> {
    private _items;
    private _head;
    get length(): number;
    push(value: T): void;
    peek(): T | undefined;
    shift(): T | undefined;
}
