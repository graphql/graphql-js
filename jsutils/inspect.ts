import { enumerableKeys } from './enumerableKeys.ts';
const MAX_STRING_LENGTH = 100;
const MAX_ITEMS = 10;
const MAX_RECURSIVE_DEPTH = 2;
/**
 * Used to print values in error messages.
 *
 * @internal
 */
export function inspect(value: unknown): string {
  try {
    return formatValue(value, []);
  } catch {
    // A getter or custom formatter can throw while reporting another error.
    return '[unavailable]';
  }
}
/** @internal */
export function truncateString(
  value: string,
  maxLength: number = MAX_STRING_LENGTH,
): string {
  if (value.length <= maxLength) {
    return value;
  }
  // Drop a trailing high surrogate so the preview ends on a character boundary.
  return value.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '') + '...';
}
function formatValue(
  value: unknown,
  seenValues: ReadonlyArray<unknown>,
): string {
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
function formatObjectValue(
  value: object | null,
  previouslySeenValues: ReadonlyArray<unknown>,
): string {
  if (value === null) {
    return 'null';
  }
  if (previouslySeenValues.includes(value)) {
    return '[Circular]';
  }
  const seenValues = [...previouslySeenValues, value];
  // A formatter can return a fresh object on every call.
  if (previouslySeenValues.length <= MAX_RECURSIVE_DEPTH && isJSONable(value)) {
    const jsonValue = value.toJSON();
    // check for infinite recursion
    if (jsonValue !== value) {
      return typeof jsonValue === 'string'
        ? truncateString(jsonValue)
        : formatValue(jsonValue, seenValues);
    }
  } else if (Array.isArray(value)) {
    return formatArray(value, seenValues);
  }
  return formatObject(value, seenValues);
}
function isJSONable(value: any): value is {
  toJSON: () => unknown;
} {
  return typeof value.toJSON === 'function';
}
function formatObject(
  object: object,
  seenValues: ReadonlyArray<unknown>,
): string {
  const properties = [];
  for (const key of enumerableKeys(object)) {
    if (seenValues.length > MAX_RECURSIVE_DEPTH) {
      return '[' + truncateString(getObjectTag(object)) + ']';
    }
    if (properties.length === MAX_ITEMS) {
      properties.push('...');
      break;
    }
    const value = (
      object as {
        [key: string]: unknown;
      }
    )[key];
    properties.push(
      truncateString(key) + ': ' + formatValue(value, seenValues),
    );
  }
  return properties.length === 0 ? '{}' : '{ ' + properties.join(', ') + ' }';
}
function formatArray(
  array: ReadonlyArray<unknown>,
  seenValues: ReadonlyArray<unknown>,
): string {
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
  } else if (remaining > 1) {
    items.push(`... ${remaining} more items`);
  }
  return '[' + items.join(', ') + ']';
}
function getObjectTag(object: object): string {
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
