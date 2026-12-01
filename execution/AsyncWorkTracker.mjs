import { isAsyncIterable } from "../jsutils/isAsyncIterable.mjs";
import { isIterableObject } from "../jsutils/isIterableObject.mjs";
import { isObjectLike } from "../jsutils/isObjectLike.mjs";
import { isPromiseLike } from "../jsutils/isPromise.mjs";
import { promiseWithResolvers } from "../jsutils/promiseWithResolvers.mjs";
import { getNullableType, isListType } from "../type/definition.mjs";
import { BufferedStreamItems } from "./BufferedStreamItems.mjs";
import { returnIteratorCatchingErrors } from "./returnIteratorCatchingErrors.mjs";
export class AsyncWorkTracker {
    constructor() {
        this.pendingAsyncWorkCount = 0;
        this.release = () => {
            if (--this.pendingAsyncWorkCount === 0 && this.idle) {
                this.idle.resolve(undefined);
                this.idle = undefined;
            }
        };
    }
    add(promiseLike) {
        promiseLike.then(this.release, this.release);
        ++this.pendingAsyncWorkCount;
    }
    addValues(values) {
        for (const value of values) {
            try {
                if (isPromiseLike(value)) {
                    this.add(value);
                }
            }
            catch {
            }
        }
    }
    run(fn) {
        const release = this.retain();
        try {
            return fn();
        }
        finally {
            release();
        }
    }
    retain() {
        ++this.pendingAsyncWorkCount;
        return this.release;
    }
    wait() {
        if (this.pendingAsyncWorkCount === 0) {
            return;
        }
        return this.waitForPendingAsyncWork();
    }
    promiseAll(values) {
        const pending = [];
        return this.promiseAllTrackOnReject(collectInputs(values, pending), pending);
    }
    promiseAllTrackOnReject(values, trackOnReject = values) {
        const promise = Promise.all(values);
        promise.catch(() => this.addValues(trackOnReject));
        return promise;
    }
    collectListValue(value, type) {
        try {
            const nullable = getNullableType(type);
            if (isPromiseLike(value)) {
                this.add(isListType(nullable)
                    ? value.then((items) => discardList(items, nullable.ofType, this))
                    : value);
            }
            else if (isListType(nullable)) {
                discardList(value, nullable.ofType, this);
            }
        }
        catch {
        }
    }
    collectIteratorPromises(iterator, itemType) {
        if (iterator instanceof BufferedStreamItems) {
            iterator.return();
            return;
        }
        try {
            while (true) {
                const iteration = iterator.next();
                if (iteration.done) {
                    return;
                }
                this.collectListValue(iteration.value, itemType);
            }
        }
        catch {
            this.closeIterator(iterator);
        }
    }
    closeIterator(iterator) {
        this.add(returnIteratorCatchingErrors(iterator));
    }
    async waitForPendingAsyncWork() {
        while (this.pendingAsyncWorkCount > 0) {
            await (this.idle ??= promiseWithResolvers()).promise;
        }
    }
}
function discardList(items, itemType, tracker) {
    if (isAsyncIterable(items)) {
        tracker.closeIterator(items[Symbol.asyncIterator]());
    }
    else if (isIterableObject(items)) {
        tracker.collectIteratorPromises(items[Symbol.iterator](), itemType);
    }
}
function* collectInputs(values, pending) {
    for (const value of values) {
        if (isObjectLike(value) || typeof value === 'function') {
            pending.push(value);
        }
        yield value;
    }
}
//# sourceMappingURL=AsyncWorkTracker.mjs.map