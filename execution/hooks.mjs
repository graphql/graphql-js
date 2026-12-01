import { ignoreRejection } from "../jsutils/ignoreRejection.mjs";
function runHookSafely(hook, info) {
    try {
        ignoreRejection(hook(info));
    }
    catch {
    }
}
export function runAsyncWorkFinishedHook(validatedExecutionArgs, sharedExecutionContext, asyncWorkFinishedHook) {
    const maybeWaitForAsyncWork = sharedExecutionContext.asyncWorkTracker.wait();
    if (maybeWaitForAsyncWork === undefined) {
        runHookSafely(asyncWorkFinishedHook, { validatedExecutionArgs });
        return;
    }
    ignoreRejection(maybeWaitForAsyncWork.then(() => {
        runHookSafely(asyncWorkFinishedHook, { validatedExecutionArgs });
    }));
}
//# sourceMappingURL=hooks.mjs.map