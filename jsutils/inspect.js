"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.inspect = inspect;
exports.truncateString = truncateString;
const enumerableKeys_ts_1 = require("./enumerableKeys.js");
const MAX_STRING_LENGTH = 100;
const MAX_ITEMS = 10;
const MAX_RECURSIVE_DEPTH = 2;
function inspect(value) {
    try {
        return formatValue(value, []);
    }
    catch {
        return '[unavailable]';
    }
}
function truncateString(value, maxLength = MAX_STRING_LENGTH) {
    if (value.length <= maxLength) {
        return value;
    }
    return value.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '') + '...';
}
function formatValue(value, seenValues) {
    switch (typeof value) {
        case 'string':
            return JSON.stringify(truncateString(value));
        case 'symbol':
            return `Symbol(${truncateString(value.description ?? '')})`;
        case 'function': {
            const name = value.name;
            return typeof name === 'string' && name !== ''
                ? `[function ${truncateString(name)}]`
                : '[function]';
        }
        case 'object':
            return formatObjectValue(value, seenValues);
        default:
            return truncateString(String(value));
    }
}
function formatObjectValue(value, previouslySeenValues) {
    if (value === null) {
        return 'null';
    }
    if (previouslySeenValues.includes(value)) {
        return '[Circular]';
    }
    const seenValues = [...previouslySeenValues, value];
    if (previouslySeenValues.length <= MAX_RECURSIVE_DEPTH && isJSONable(value)) {
        const jsonValue = value.toJSON();
        if (jsonValue !== value) {
            return typeof jsonValue === 'string'
                ? truncateString(jsonValue)
                : formatValue(jsonValue, seenValues);
        }
    }
    else if (Array.isArray(value)) {
        return formatArray(value, seenValues);
    }
    return formatObject(value, seenValues);
}
function isJSONable(value) {
    return typeof value.toJSON === 'function';
}
function formatObject(object, seenValues) {
    const properties = [];
    for (const key of (0, enumerableKeys_ts_1.enumerableKeys)(object)) {
        if (seenValues.length > MAX_RECURSIVE_DEPTH) {
            return '[' + truncateString(getObjectTag(object)) + ']';
        }
        if (properties.length === MAX_ITEMS) {
            properties.push('...');
            break;
        }
        const value = object[key];
        properties.push(truncateString(key) + ': ' + formatValue(value, seenValues));
    }
    return properties.length === 0 ? '{}' : '{ ' + properties.join(', ') + ' }';
}
function formatArray(array, seenValues) {
    if (array.length === 0) {
        return '[]';
    }
    if (seenValues.length > MAX_RECURSIVE_DEPTH) {
        return '[Array]';
    }
    const len = Math.min(MAX_ITEMS, array.length);
    const remaining = array.length - len;
    const items = [];
    for (let i = 0; i < len; ++i) {
        items.push(formatValue(array[i], seenValues));
    }
    if (remaining === 1) {
        items.push('... 1 more item');
    }
    else if (remaining > 1) {
        items.push(`... ${remaining} more items`);
    }
    return '[' + items.join(', ') + ']';
}
function getObjectTag(object) {
    const tag = Object.prototype.toString
        .call(object)
        .replace(/^\[object /, '')
        .replace(/]$/, '');
    if (tag === 'Object' && typeof object.constructor === 'function') {
        const name = object.constructor.name;
        if (typeof name === 'string' && name !== '') {
            return name;
        }
    }
    return tag;
}
//# sourceMappingURL=inspect.js.map