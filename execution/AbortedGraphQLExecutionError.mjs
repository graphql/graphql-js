import { isObjectLike } from "../jsutils/isObjectLike.mjs";
export class AbortedGraphQLExecutionError extends Error {
    constructor(reason, result) {
        super(getAbortReasonMessage(reason), { cause: reason });
        this.name = 'AbortedGraphQLExecutionError';
        this.abortedResult = result;
    }
    get [Symbol.toStringTag]() {
        return 'AbortedGraphQLExecutionError';
    }
}
function getAbortReasonMessage(reason) {
    try {
        if (isObjectLike(reason)) {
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
//# sourceMappingURL=AbortedGraphQLExecutionError.mjs.map