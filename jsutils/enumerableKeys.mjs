export function* enumerableKeys(obj) {
    for (const key in obj) {
        if (Object.hasOwn(obj, key)) {
            yield key;
        }
    }
}
//# sourceMappingURL=enumerableKeys.mjs.map