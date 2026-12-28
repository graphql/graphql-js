"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.enumerableKeys = enumerableKeys;
function* enumerableKeys(obj) {
    for (const key in obj) {
        if (Object.hasOwn(obj, key)) {
            yield key;
        }
    }
}
//# sourceMappingURL=enumerableKeys.js.map