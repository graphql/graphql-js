/* eslint-disable flowtype/no-weak-types */
import nodejsCustomInspectSymbol from './nodejsCustomInspectSymbol';

const MAX_STRING_LENGTH = 100;
const MAX_ITEMS = 10;
const MAX_RECURSIVE_DEPTH = 2;

/**
 * Used to print values in error messages.
 */
export default function inspect(value: mixed): string {
  return formatValue(value, []);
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

function formatValue(value: mixed, seenValues: Array<mixed>): string {
  switch (typeof value) {
    case 'string':
      return JSON.stringify(truncateString(value));
    case 'symbol': {
      // Node 10 has no Symbol.prototype.description.
      const description = String(value).slice(7, -1);
      return `Symbol(${truncateString(description)})`;
    }
    case 'function': {
      const name = value.name;
      return typeof name === 'string' && name !== ''
        ? `[function ${truncateString(name)}]`
        : '[function]';
    }
    case 'object':
      if (value === null) {
        return 'null';
      }
      return formatObjectValue(value, seenValues);
    default:
      return truncateString(String(value));
  }
}

function formatObjectValue(
  value: Object,
  previouslySeenValues: Array<mixed>,
): string {
  if (previouslySeenValues.indexOf(value) !== -1) {
    return '[Circular]';
  }

  const seenValues = [...previouslySeenValues, value];

  // A formatter can return a fresh object on every call.
  const customInspectFn =
    previouslySeenValues.length <= MAX_RECURSIVE_DEPTH
      ? getCustomFn(value)
      : undefined;

  if (customInspectFn !== undefined) {
    const customValue = customInspectFn.call(value);

    // check for infinite recursion
    if (customValue !== value) {
      return typeof customValue === 'string'
        ? truncateString(customValue)
        : formatValue(customValue, seenValues);
    }
  } else if (Array.isArray(value)) {
    return formatArray(value, seenValues);
  }

  return formatObject(value, seenValues);
}

function formatObject(object: Object, seenValues: Array<mixed>): string {
  const properties = [];
  for (const key in object) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) {
      continue;
    }
    if (seenValues.length > MAX_RECURSIVE_DEPTH) {
      return '[' + truncateString(getObjectTag(object)) + ']';
    }

    if (properties.length === MAX_ITEMS) {
      properties.push('...');
      break;
    }

    const value = object[key];
    properties.push(
      truncateString(key) + ': ' + formatValue(value, seenValues),
    );
  }
  return properties.length === 0 ? '{}' : '{ ' + properties.join(', ') + ' }';
}

function formatArray(array: Array<mixed>, seenValues: Array<mixed>): string {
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

function getCustomFn(object: Object) {
  const customInspectFn = object[String(nodejsCustomInspectSymbol)];

  if (typeof customInspectFn === 'function') {
    return customInspectFn;
  }

  if (typeof object.inspect === 'function') {
    return object.inspect;
  }
}

function getObjectTag(object: Object): string {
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
