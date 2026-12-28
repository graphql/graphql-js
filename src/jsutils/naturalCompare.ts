/**
 * Returns a number indicating whether a reference string comes before, or after,
 * or is the same as the given string in natural sort order.
 *
 * See: https://en.wikipedia.org/wiki/Natural_sort_order
 *
 * @internal
 */
export function naturalCompare(aStr: string, bStr: string): number {
  let i = 0;
  while (i < aStr.length && i < bStr.length) {
    const aChar = aStr.charCodeAt(i);
    const bChar = bStr.charCodeAt(i);
    let diff = aChar - bChar;
    ++i;

    // Compare leading zeros one at a time. For the remaining digits, the
    // longer number sorts last. If lengths match, the first difference wins.
    if (
      isDigit(aChar) &&
      isDigit(bChar) &&
      aChar !== DIGIT_0 &&
      bChar !== DIGIT_0
    ) {
      while (isDigit(aStr.charCodeAt(i)) && isDigit(bStr.charCodeAt(i))) {
        if (diff === 0) {
          diff = aStr.charCodeAt(i) - bStr.charCodeAt(i);
        }
        ++i;
      }
      if (isDigit(aStr.charCodeAt(i))) {
        return 1;
      }
      if (isDigit(bStr.charCodeAt(i))) {
        return -1;
      }
    }

    if (diff !== 0) {
      return diff < 0 ? -1 : 1;
    }
  }

  return aStr.length - bStr.length;
}

const DIGIT_0 = 48;
const DIGIT_9 = 57;

function isDigit(code: number): boolean {
  return DIGIT_0 <= code && code <= DIGIT_9;
}
