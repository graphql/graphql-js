"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.concatIterables = concatIterables;
function* concatIterables(...iterables) {
    for (const iterable of iterables) {
        yield* iterable;
    }
}
//# sourceMappingURL=concatIterables.js.map