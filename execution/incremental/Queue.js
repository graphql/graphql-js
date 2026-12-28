"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Queue = void 0;
const FifoQueue_ts_1 = require("../../jsutils/FifoQueue.js");
const ignoreRejection_ts_1 = require("../../jsutils/ignoreRejection.js");
const isPromise_ts_1 = require("../../jsutils/isPromise.js");
const promiseWithResolvers_ts_1 = require("../../jsutils/promiseWithResolvers.js");
const withConcurrentAbruptClose_ts_1 = require("../withConcurrentAbruptClose.js");
class Queue {
    constructor(executor, initialCapacity = 1) {
        this._waiters = [];
        this._entries = new FifoQueue_ts_1.FifoQueue();
        this._isStopped = false;
        this._stopRequested = false;
        this._stopCleanupCallbacks = [];
        this._batchRequests = new Set();
        this._capacity = this._normalizeCapacity(initialCapacity);
        const { promise: started, resolve: resolveStarted } = (0, promiseWithResolvers_ts_1.promiseWithResolvers)();
        this._resolveStarted = resolveStarted;
        try {
            const result = executor({
                push: this._push.bind(this),
                stop: (reason) => this._stop(reason === undefined ? undefined : { reason }),
                onStop: this._onStop.bind(this),
                started,
            });
            if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                result.then(undefined, (reason) => this._stop({ reason }));
            }
        }
        catch (reason) {
            (0, ignoreRejection_ts_1.ignoreRejection)(this._stop({ reason }));
        }
    }
    subscribe(reducer = (generator) => Array.from(generator)) {
        const generator = this._iteratorLoop(reducer);
        return (0, withConcurrentAbruptClose_ts_1.withConcurrentAbruptClose)(generator, () => this.cancel(), this.abort.bind(this));
    }
    cancel() {
        return this._terminate(undefined, () => {
            this._isStopped = true;
            this._batchRequests.forEach((request) => request.resolve(undefined));
            this._batchRequests.clear();
        });
    }
    abort(reason) {
        return this._terminate(reason, () => {
            this._isStopped = true;
            if (this._batchRequests.size) {
                this._rejectBatchRequests(reason);
                return;
            }
            this._stopOutcome = { status: 'rejected', reason };
        });
    }
    async forEachBatch(reducer) {
        const sub = this.subscribe(async (generator) => {
            const { promise: drained, resolve } = (0, promiseWithResolvers_ts_1.promiseWithResolvers)();
            const wrappedBatch = (function* wrapper() {
                try {
                    yield* generator;
                }
                finally {
                    resolve();
                }
            })();
            await Promise.all([reducer(wrappedBatch), drained]);
        });
        for await (const _ of sub) {
        }
    }
    setCapacity(nextCapacity) {
        this._capacity = this._normalizeCapacity(nextCapacity);
        this._flush();
    }
    getCapacity() {
        return this._capacity;
    }
    isStopped() {
        return this._isStopped;
    }
    _normalizeCapacity(capacity) {
        return Math.max(1, Math.floor(capacity));
    }
    _flush() {
        if (this._waiters.length > 0 && this._entries.length < this._capacity) {
            for (const resolve of this._waiters) {
                resolve();
            }
            this._waiters = [];
        }
    }
    _reserve() {
        if (this._entries.length + 1 < this._capacity) {
            return undefined;
        }
        const { promise, resolve } = (0, promiseWithResolvers_ts_1.promiseWithResolvers)();
        this._waiters.push(resolve);
        return promise;
    }
    _onStop(cleanup) {
        if (this._stopRequested) {
            throw new Error('Cannot register onStop cleanup after stop has been requested.');
        }
        this._stopCleanupCallbacks.push(cleanup);
    }
    _runStopCleanup(reason, afterCleanup) {
        const cleanupPromises = [];
        for (const cleanup of this._stopCleanupCallbacks) {
            try {
                const result = cleanup(reason);
                if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                    cleanupPromises.push(result);
                }
            }
            catch {
            }
        }
        if (cleanupPromises.length > 0) {
            this._stopCompletion = Promise.allSettled(cleanupPromises)
                .then(afterCleanup)
                .then(() => undefined);
            return this._stopCompletion;
        }
        afterCleanup();
    }
    async *_iteratorLoop(reducer) {
        this._resolveStarted();
        let nextBatch;
        try {
            while ((nextBatch = await this._waitForNextBatch())) {
                let reduced = reducer(nextBatch);
                if ((0, isPromise_ts_1.isPromiseLike)(reduced)) {
                    reduced = await reduced;
                }
                if (reduced === undefined) {
                    continue;
                }
                yield reduced;
            }
        }
        catch (error) {
            if (!this._isStopped) {
                await this._fail(error);
            }
            throw error;
        }
    }
    _waitForNextBatch() {
        const { promise, resolve, reject } = (0, promiseWithResolvers_ts_1.promiseWithResolvers)();
        this._batchRequests.add({ resolve, reject });
        this._deliverBatchIfReady();
        return promise;
    }
    _push(item, abortable) {
        if (this._stopRequested) {
            throw new Error('Cannot push after stop has been requested.');
        }
        const maybePushPromise = this._reserve();
        if ((0, isPromise_ts_1.isPromiseLike)(item)) {
            const entry = { abortable };
            this._entries.push(entry);
            item.then((resolved) => {
                entry.settled = { status: 'fulfilled', value: resolved };
                this._deliverBatchIfReady();
            }, (reason) => {
                entry.settled = { status: 'rejected', reason };
                this._deliverBatchIfReady();
            });
        }
        else {
            this._entries.push({
                abortable,
                settled: { status: 'fulfilled', value: item },
            });
            this._deliverBatchIfReady();
        }
        return maybePushPromise;
    }
    _terminate(reason, afterCleanup) {
        if (this._stopRequested) {
            if (this._entries.length > 0) {
                this._discardEntries(reason);
                this._deliverBatchIfReady();
            }
            return this._stopCompletion;
        }
        this._stopRequested = true;
        this._discardEntries(reason);
        return this._runStopCleanup(reason, afterCleanup);
    }
    _discardEntries(reason) {
        const entries = this._entries;
        this._entries = new FifoQueue_ts_1.FifoQueue();
        this._flush();
        let entry;
        while ((entry = entries.shift()) !== undefined) {
            try {
                entry.abortable?.abort(reason);
            }
            catch {
            }
        }
    }
    _stop(failure) {
        if (this._stopRequested) {
            return this._stopCompletion;
        }
        this._stopRequested = true;
        const stopCompletion = this._runStopCleanup(failure?.reason, () => {
            if (this._isStopped) {
                return;
            }
            if (failure !== undefined) {
                this._stopOutcome = { status: 'rejected', reason: failure.reason };
            }
            else if (this._entries.length === 0) {
                this._isStopped = true;
            }
            else {
                this._stopOutcome = 'stop';
            }
            this._deliverBatchIfReady();
        });
        (0, ignoreRejection_ts_1.ignoreRejection)(stopCompletion);
        return stopCompletion;
    }
    _deliverBatchIfReady() {
        if (!this._batchRequests.size) {
            return;
        }
        const settled = this._peekSettled();
        const requests = this._batchRequests;
        if (settled !== undefined) {
            if (settled.status === 'fulfilled') {
                this._batchRequests = new Set();
                requests.forEach((request) => request.resolve(this._drainBatch()));
                return;
            }
            (0, ignoreRejection_ts_1.ignoreRejection)(this._fail(settled.reason));
        }
        else if (this._isStopped) {
            this._batchRequests = new Set();
            requests.forEach((request) => request.resolve(undefined));
        }
    }
    _fail(reason) {
        if (!this._stopRequested) {
            return this.abort(reason);
        }
        this._isStopped = true;
        this._stopOutcome = undefined;
        this._discardEntries(reason);
        this._rejectBatchRequests(reason);
    }
    _rejectBatchRequests(reason) {
        this._batchRequests.forEach((request) => request.reject(reason));
        this._batchRequests.clear();
    }
    *_drainBatch() {
        while (true) {
            const settled = this._peekSettled();
            if (settled?.status !== 'fulfilled') {
                return;
            }
            this._entries.shift();
            this._flush();
            yield settled.value;
        }
    }
    _peekSettled() {
        const item = this._entries.peek();
        if (item !== undefined) {
            return item.settled;
        }
        if (this._stopOutcome === 'stop') {
            this._isStopped = true;
            return;
        }
        return this._stopOutcome;
    }
}
exports.Queue = Queue;
//# sourceMappingURL=Queue.js.map