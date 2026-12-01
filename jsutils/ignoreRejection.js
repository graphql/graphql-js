"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ignoreRejection = ignoreRejection;
const isPromise_ts_1 = require("./isPromise.js");
function ignoreRejection(value) {
    try {
        if ((0, isPromise_ts_1.isPromiseLike)(value)) {
            value.then(undefined, () => undefined);
        }
    }
    catch {
    }
}
//# sourceMappingURL=ignoreRejection.js.map