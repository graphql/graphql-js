"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FifoQueue = void 0;
class FifoQueue {
    constructor() {
        this._items = [];
        this._head = 0;
    }
    get length() {
        return this._items.length - this._head;
    }
    push(value) {
        this._items.push(value);
    }
    peek() {
        return this._items[this._head];
    }
    shift() {
        if (this._items.length <= 1) {
            return this._items.pop();
        }
        const value = this._items[this._head];
        this._items[this._head] = undefined;
        this._head++;
        if (this._head >= this.length) {
            this._items = this._items.slice(this._head);
            this._head = 0;
        }
        return value;
    }
}
exports.FifoQueue = FifoQueue;
//# sourceMappingURL=FifoQueue.js.map