"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Computation = void 0;
const isPromise_ts_1 = require("../../jsutils/isPromise.js");
class Computation {
    constructor(fn, onAbort) {
        this._started = false;
        this._fn = fn;
        this._onAbort = onAbort;
    }
    prime() {
        if (this._maybePromise) {
            return this._maybePromise;
        }
        this._started = true;
        try {
            const result = this._fn();
            if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                result.then((value) => this._setResult({ status: 'fulfilled', value }), (reason) => this._setResult({ status: 'rejected', reason }));
                return this._setResult({ status: 'pending', promise: result });
            }
            return this._setResult({ status: 'fulfilled', value: result });
        }
        catch (reason) {
            return this._setResult({ status: 'rejected', reason });
        }
    }
    result() {
        const maybePromise = this.prime();
        switch (maybePromise.status) {
            case 'fulfilled':
                return maybePromise.value;
            case 'rejected':
                throw maybePromise.reason;
            case 'pending': {
                return maybePromise.promise;
            }
        }
    }
    abort(reason) {
        const status = this._maybePromise?.status;
        if (status === 'rejected') {
            return;
        }
        if (status !== 'fulfilled') {
            this._maybePromise = { status: 'rejected', reason };
        }
        if (this._started) {
            const onAbort = this._onAbort;
            this._onAbort = undefined;
            return onAbort?.(reason);
        }
    }
    _setResult(result) {
        if (this._maybePromise?.status === 'rejected') {
            return this._maybePromise;
        }
        this._maybePromise = result;
        return result;
    }
}
exports.Computation = Computation;
//# sourceMappingURL=Computation.js.map