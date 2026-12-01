"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runAsyncWorkFinishedHook = runAsyncWorkFinishedHook;
const ignoreRejection_ts_1 = require("../jsutils/ignoreRejection.js");
function runHookSafely(hook, info) {
    try {
        (0, ignoreRejection_ts_1.ignoreRejection)(hook(info));
    }
    catch {
    }
}
function runAsyncWorkFinishedHook(validatedExecutionArgs, sharedExecutionContext, asyncWorkFinishedHook) {
    const maybeWaitForAsyncWork = sharedExecutionContext.asyncWorkTracker.wait();
    if (maybeWaitForAsyncWork === undefined) {
        runHookSafely(asyncWorkFinishedHook, { validatedExecutionArgs });
        return;
    }
    (0, ignoreRejection_ts_1.ignoreRejection)(maybeWaitForAsyncWork.then(() => {
        runHookSafely(asyncWorkFinishedHook, { validatedExecutionArgs });
    }));
}
//# sourceMappingURL=hooks.js.map