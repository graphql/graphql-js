"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BufferedStreamItems = void 0;
const isAsyncIterable_ts_1 = require("../jsutils/isAsyncIterable.js");
const isIterableObject_ts_1 = require("../jsutils/isIterableObject.js");
const isPromise_ts_1 = require("../jsutils/isPromise.js");
const toError_ts_1 = require("../jsutils/toError.js");
const definition_ts_1 = require("../type/definition.js");
class BufferedStreamItems {
    constructor(iterator, itemType, tracker) {
        this.items = [];
        const nullable = (0, definition_ts_1.getNullableType)(itemType);
        let bufferList;
        if ((0, definition_ts_1.isListType)(nullable)) {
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
                    if ((0, isPromise_ts_1.isPromiseLike)(value)) {
                        const pending = bufferList ? value.then(bufferList) : value;
                        tracker.add(pending);
                        this.items.push(pending);
                    }
                    else {
                        this.items.push(bufferList ? bufferList(value) : value);
                    }
                }
                catch (error) {
                    this.items.push((0, toError_ts_1.toError)(error));
                }
            }
        }
        catch (error) {
            tracker.closeIterator(iterator);
            this.failure = { error };
        }
        this.items.reverse();
    }
    [Symbol.iterator]() {
        return this;
    }
    next() {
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
    return() {
        if (this.discardItem) {
            while (this.items.length > 0) {
                this.discardItem(this.items.pop());
            }
        }
        else {
            this.items.length = 0;
        }
        this.failure = undefined;
        return { done: true, value: undefined };
    }
}
exports.BufferedStreamItems = BufferedStreamItems;
function bufferNestedList(value, itemType, tracker) {
    if (value instanceof Error ||
        (0, isAsyncIterable_ts_1.isAsyncIterable)(value) ||
        !(0, isIterableObject_ts_1.isIterableObject)(value)) {
        return value;
    }
    return new BufferedStreamItems(value[Symbol.iterator](), itemType, tracker);
}
//# sourceMappingURL=BufferedStreamItems.js.map