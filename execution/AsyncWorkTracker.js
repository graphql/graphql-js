"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AsyncWorkTracker = void 0;
const isAsyncIterable_ts_1 = require("../jsutils/isAsyncIterable.js");
const isIterableObject_ts_1 = require("../jsutils/isIterableObject.js");
const isObjectLike_ts_1 = require("../jsutils/isObjectLike.js");
const isPromise_ts_1 = require("../jsutils/isPromise.js");
const promiseWithResolvers_ts_1 = require("../jsutils/promiseWithResolvers.js");
const definition_ts_1 = require("../type/definition.js");
const BufferedStreamItems_ts_1 = require("./BufferedStreamItems.js");
const returnIteratorCatchingErrors_ts_1 = require("./returnIteratorCatchingErrors.js");
class AsyncWorkTracker {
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
                if ((0, isPromise_ts_1.isPromiseLike)(value)) {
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
            const nullable = (0, definition_ts_1.getNullableType)(type);
            if ((0, isPromise_ts_1.isPromiseLike)(value)) {
                this.add((0, definition_ts_1.isListType)(nullable)
                    ? value.then((items) => discardList(items, nullable.ofType, this))
                    : value);
            }
            else if ((0, definition_ts_1.isListType)(nullable)) {
                discardList(value, nullable.ofType, this);
            }
        }
        catch {
        }
    }
    collectIteratorPromises(iterator, itemType) {
        if (iterator instanceof BufferedStreamItems_ts_1.BufferedStreamItems) {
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
        this.add((0, returnIteratorCatchingErrors_ts_1.returnIteratorCatchingErrors)(iterator));
    }
    async waitForPendingAsyncWork() {
        while (this.pendingAsyncWorkCount > 0) {
            await (this.idle ??= (0, promiseWithResolvers_ts_1.promiseWithResolvers)()).promise;
        }
    }
}
exports.AsyncWorkTracker = AsyncWorkTracker;
function discardList(items, itemType, tracker) {
    if ((0, isAsyncIterable_ts_1.isAsyncIterable)(items)) {
        tracker.closeIterator(items[Symbol.asyncIterator]());
    }
    else if ((0, isIterableObject_ts_1.isIterableObject)(items)) {
        tracker.collectIteratorPromises(items[Symbol.iterator](), itemType);
    }
}
function* collectInputs(values, pending) {
    for (const value of values) {
        if ((0, isObjectLike_ts_1.isObjectLike)(value) || typeof value === 'function') {
            pending.push(value);
        }
        yield value;
    }
}
//# sourceMappingURL=AsyncWorkTracker.js.map