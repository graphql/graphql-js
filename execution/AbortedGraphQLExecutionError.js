"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AbortedGraphQLExecutionError = void 0;
const isObjectLike_ts_1 = require("../jsutils/isObjectLike.js");
class AbortedGraphQLExecutionError extends Error {
    constructor(reason, result) {
        super(getAbortReasonMessage(reason), { cause: reason });
        this.name = 'AbortedGraphQLExecutionError';
        this.abortedResult = result;
    }
    get [Symbol.toStringTag]() {
        return 'AbortedGraphQLExecutionError';
    }
}
exports.AbortedGraphQLExecutionError = AbortedGraphQLExecutionError;
function getAbortReasonMessage(reason) {
    try {
        if ((0, isObjectLike_ts_1.isObjectLike)(reason)) {
            const message = reason.message;
            if (typeof message === 'string') {
                return message;
            }
        }
        return String(reason);
    }
    catch {
        return 'This operation was aborted';
    }
}
//# sourceMappingURL=AbortedGraphQLExecutionError.js.map