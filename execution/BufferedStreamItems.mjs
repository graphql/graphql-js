import { isAsyncIterable } from "../jsutils/isAsyncIterable.mjs";
import { isIterableObject } from "../jsutils/isIterableObject.mjs";
import { isPromiseLike } from "../jsutils/isPromise.mjs";
import { toError } from "../jsutils/toError.mjs";
import { getNullableType, isListType } from "../type/definition.mjs";
export class BufferedStreamItems {
    constructor(iterator, itemType, tracker) {
        this.items = [];
        const nullable = getNullableType(itemType);
        let bufferList;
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
                    }
                    else {
                        this.items.push(bufferList ? bufferList(value) : value);
                    }
                }
                catch (error) {
                    this.items.push(toError(error));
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
function bufferNestedList(value, itemType, tracker) {
    if (value instanceof Error ||
        isAsyncIterable(value) ||
        !isIterableObject(value)) {
        return value;
    }
    return new BufferedStreamItems(value[Symbol.iterator](), itemType, tracker);
}
//# sourceMappingURL=BufferedStreamItems.mjs.map