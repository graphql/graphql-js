/** @category Source */

import type { Source } from './source';

const lineStartIndexes = new WeakMap<Source, LineStartIndex>();

/** Represents a location in a Source. */
export interface SourceLocation {
  /** One-indexed line number in the source document. */
  readonly line: number;
  /** One-indexed column number in the source document. */
  readonly column: number;
}

/**
 * Takes a Source and a UTF-16 code unit offset, and returns the corresponding
 * line and column as a SourceLocation.
 * @param source - The source document that contains the position.
 * @param position - The UTF-16 code unit offset in the source body.
 * @returns The 1-indexed line and column for the given source position.
 * @example
 * ```ts
 * import { Source, getLocation } from 'graphql/language';
 *
 * const source = new Source('type Query { hello: String }');
 * const location = getLocation(source, 13); // => { line: 1, column: 14 }
 * ```
 */
export function getLocation(source: Source, position: number): SourceLocation {
  return getLineStartIndex(source).getLocation(position);
}

/** @internal */
export function getLocations(
  locations: ReadonlyArray<{ source: Source; start: number }>,
): Array<SourceLocation> {
  return locations.map(({ source, start }) => getLocation(source, start));
}

/** @internal */
export function getLineStartIndex(source: Source): LineStartIndex {
  const { body } = source;
  let index = lineStartIndexes.get(source);
  // Source.body is writable, so the same source can need a new index.
  if (index?.body !== body) {
    index = new LineStartIndex(body);
    lineStartIndexes.set(source, index);
  }
  return index;
}

class LineStartIndex {
  body: string;
  private lineStarts: Array<number> = [0];
  private lineEndings = /\r\n|[\n\r]/g;

  constructor(body: string) {
    this.body = body;
  }

  getLocation(position: number): SourceLocation {
    const line = this.getLineNumber(position);
    return { line, column: position + 1 - this.lineStarts[line - 1] };
  }

  // Both line numbers are one-based and inclusive.
  getLines(firstLine: number, lastLine: number): Array<string> {
    const { body, lineStarts, lineEndings } = this;
    while (
      lineStarts.length <= lastLine &&
      lineEndings.lastIndex < body.length
    ) {
      this.scanNextLine();
    }

    const lines: Array<string> = [];
    const lastAvailableLine = Math.min(lastLine, lineStarts.length);
    for (let line = firstLine; line <= lastAvailableLine; ++line) {
      let end = lineStarts[line];
      if (end !== undefined) {
        // Exclude the CR, LF, or CRLF before the next line.
        end -= body.endsWith('\r\n', end) ? 2 : 1;
      }
      lines.push(body.slice(lineStarts[line - 1], end));
    }
    return lines;
  }

  private getLineNumber(position: number): number {
    const { body, lineStarts, lineEndings } = this;
    const penultimateLineStart = lineStarts[lineStarts.length - 2] ?? 0;
    if (position >= penultimateLineStart) {
      const end = Math.min(position, body.length);
      while (lineEndings.lastIndex < end) {
        this.scanNextLine();
      }
      // The scan can reach the start of the line after the position.
      const lastLine = lineStarts.length;
      return position < lineStarts[lastLine - 1] ? lastLine - 1 : lastLine;
    }

    // The position precedes the last two indexed lines. Search the earlier lines.
    let low = 1;
    let high = Math.max(1, lineStarts.length - 2);
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (lineStarts[mid] <= position) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return low;
  }

  private scanNextLine(): void {
    const { body, lineStarts, lineEndings } = this;
    if (lineEndings.test(body)) {
      lineStarts.push(lineEndings.lastIndex);
    } else {
      // A failed test resets lastIndex to zero. Keep the cursor at EOF.
      lineEndings.lastIndex = body.length;
    }
  }
}
