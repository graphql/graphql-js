/** @category Execution */

import { ignoreRejection } from '../jsutils/ignoreRejection.ts';

import type { SharedExecutionContext } from './createSharedExecutionContext.ts';
import type {
  AsyncWorkFinishedInfo,
  ValidatedExecutionArgs,
} from './ExecutionArgs.ts';

function runHookSafely<TInfo>(
  hook: (info: TInfo) => unknown,
  info: TInfo,
): void {
  try {
    ignoreRejection(hook(info));
  } catch {
    // ignore hook errors
  }
}

/** @internal */
export function runAsyncWorkFinishedHook(
  validatedExecutionArgs: ValidatedExecutionArgs,
  sharedExecutionContext: SharedExecutionContext,
  asyncWorkFinishedHook: (info: AsyncWorkFinishedInfo) => void,
): void {
  const maybeWaitForAsyncWork = sharedExecutionContext.asyncWorkTracker.wait();
  if (maybeWaitForAsyncWork === undefined) {
    runHookSafely(asyncWorkFinishedHook, { validatedExecutionArgs });
    return;
  }
  ignoreRejection(
    maybeWaitForAsyncWork.then(() => {
      runHookSafely(asyncWorkFinishedHook, { validatedExecutionArgs });
    }),
  );
}
