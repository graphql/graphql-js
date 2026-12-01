import { ignoreRejection } from "../jsutils/ignoreRejection.mjs";
import { cancellablePromise } from "./cancellablePromise.mjs";
import { returnIteratorCatchingErrors } from "./returnIteratorCatchingErrors.mjs";
import { withConcurrentAbruptClose } from "./withConcurrentAbruptClose.mjs";
export function mapAsyncIterable(iterable, mapFn, abortSignal) {
    const iterator = iterable[Symbol.asyncIterator]();
    let closed = false;
    const generator = withConcurrentAbruptClose(map(), close, (reason) => close(true, reason));
    if (!abortSignal) {
        return generator;
    }
    let aborted = false;
    if (abortSignal.aborted) {
        abort();
    }
    else {
        abortSignal.addEventListener('abort', abort);
    }
    return {
        ...generator,
        next() {
            const result = generator.next();
            return closed && !aborted
                ? result
                : cancellablePromise(result, abortSignal);
        },
    };
    function abort() {
        aborted = true;
        ignoreRejection(generator.return());
    }
    async function* map() {
        try {
            while (!closed) {
                const iteration = await iterator.next();
                if (iteration.done) {
                    finish();
                    return;
                }
                if (closed) {
                    ignoreRejection(iteration.value);
                    return;
                }
                yield mapFn(iteration.value);
            }
        }
        catch (error) {
            await close();
            throw error;
        }
    }
    async function close(throwing = false, reason) {
        if (closed) {
            return;
        }
        finish();
        const thrown = throwing ? iterator.throw?.(reason) : undefined;
        if (thrown !== undefined) {
            const iteration = await thrown;
            if (iteration.done) {
                return;
            }
            ignoreRejection(iteration.value);
        }
        await returnIteratorCatchingErrors(iterator);
    }
    function finish() {
        closed = true;
        abortSignal?.removeEventListener('abort', abort);
    }
}
//# sourceMappingURL=mapAsyncIterable.mjs.map