import { isPromiseLike } from "./isPromise.mjs";
export function ignoreRejection(value) {
    try {
        if (isPromiseLike(value)) {
            value.then(undefined, () => undefined);
        }
    }
    catch {
    }
}
//# sourceMappingURL=ignoreRejection.mjs.map