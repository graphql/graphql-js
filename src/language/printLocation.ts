/** @category Source */

import type { Location } from './ast.ts';
import type { SourceLocation } from './location.ts';
import { getLineStartIndex, getLocation } from './location.ts';
import type { Source } from './source.ts';

/**
 * Render a helpful description of the location in the GraphQL Source document.
 * @param location - The AST location to print.
 * @returns A formatted source excerpt with line and column information.
 * @example
 * ```ts
 * import { parse, printLocation } from 'graphql/language';
 *
 * const document = parse('type Query { hello: String }');
 * const location = document.definitions[0].loc;
 *
 * if (location) {
 *   const printed = printLocation(location); // => 'GraphQL request:1:1\n1 | type Query { hello: String }\n  | ^'
 * }
 * ```
 */
export function printLocation(location: Location): string {
  return printSourceLocation(
    location.source,
    getLocation(location.source, location.start),
  );
}

/**
 * Render a helpful description of the location in the GraphQL Source document.
 * @param source - The source document that contains the location.
 * @param sourceLocation - The 1-indexed line and column to print.
 * @returns A formatted source excerpt with line and column information.
 * @example
 * ```ts
 * import { Source, printSourceLocation } from 'graphql/language';
 *
 * const source = new Source('type Query { hello: String }');
 * const printed = printSourceLocation(source, { line: 1, column: 14 }); // => 'GraphQL request:1:14\n1 | type Query { hello: String }\n  |              ^'
 * ```
 */
export function printSourceLocation(
  source: Source,
  sourceLocation: SourceLocation,
): string {
  const firstLineColumnOffset = source.locationOffset.column - 1;

  // Include one line of context on either side of the location.
  const firstLine = Math.max(1, sourceLocation.line - 1);
  const lines = getLineStartIndex(source).getLines(
    firstLine,
    sourceLocation.line + 1,
  );
  if (firstLine === 1) {
    // Line 1 keeps its padding even when shown as context for line 2.
    lines[0] = ''.padStart(firstLineColumnOffset) + lines[0];
  }

  const lineIndex = sourceLocation.line - firstLine;
  const lineOffset = source.locationOffset.line - 1;
  const lineNum = sourceLocation.line + lineOffset;

  const columnOffset = sourceLocation.line === 1 ? firstLineColumnOffset : 0;
  const columnNum = sourceLocation.column + columnOffset;
  const locationStr = `${source.name}:${lineNum}:${columnNum}\n`;

  const locationLine = lines[lineIndex];

  // Special case for minified documents
  if (locationLine.length > 120) {
    // If a surrogate pair crosses a boundary, keep it in the next chunk.
    const chunkStart = (index: number): number => {
      const offset = index * 80;
      return (locationLine.codePointAt(offset - 1) ?? 0) > 0xffff
        ? offset - 1
        : offset;
    };

    // At EOF, point just after the last character, even in a full chunk.
    const lastSubLineIndex = Math.ceil(locationLine.length / 80) - 1;
    const column = Math.min(columnNum, locationLine.length);
    let subLineIndex = Math.floor((column - 1) / 80);
    if (column > chunkStart(subLineIndex + 1)) {
      ++subLineIndex;
    }

    const subLines: Array<readonly [string, string]> = [];
    for (let i = 0; i <= Math.min(subLineIndex + 1, lastSubLineIndex); ++i) {
      if (i === 2 && i < subLineIndex - 1) {
        subLines.push([
          '',
          omittedColumns(chunkStart(subLineIndex - 1) - chunkStart(i)),
        ]);
        i = subLineIndex - 1;
      }
      const start = chunkStart(i);
      const prefix = i === 0 ? `${lineNum} |` : '|';
      subLines.push([prefix, locationLine.slice(start, chunkStart(i + 1))]);
      if (i === subLineIndex) {
        const subLineColumnNum = columnNum - start;
        subLines.push(['|', '^'.padStart(subLineColumnNum)]);
      }
    }
    return locationStr + printPrefixedLines(subLines);
  }

  // A short line can have minified lines on either side.
  for (let i = 0; i < lines.length; ++i) {
    const line = lines[i];
    if (line.length > 320) {
      // Keep the first two chunks and the last without splitting a surrogate pair.
      const start = line.slice(0, 160).replace(/[\uD800-\uDBFF]$/, '');
      const end = line.slice(-80).replace(/^[\uDC00-\uDFFF]/, '');
      lines[i] =
        start + omittedColumns(line.length - start.length - end.length) + end;
    }
  }

  return (
    locationStr +
    printPrefixedLines([
      // Lines specified like this: ["prefix", "string"],
      [`${lineNum - 1} |`, lines[lineIndex - 1]],
      [`${lineNum} |`, locationLine],
      ['|', '^'.padStart(columnNum)],
      [`${lineNum + 1} |`, lines[lineIndex + 1]],
    ])
  );
}

function omittedColumns(count: number): string {
  return `[...${count.toLocaleString('en-US')} columns omitted...]`;
}

function printPrefixedLines(
  lines: ReadonlyArray<readonly [string, string]>,
): string {
  const existingLines = lines.filter(([_, line]) => line !== undefined);

  const padLen = Math.max(...existingLines.map(([prefix]) => prefix.length));
  return existingLines
    .map(([prefix, line]) =>
      prefix === '' ? line : prefix.padStart(padLen) + (line ? ' ' + line : ''),
    )
    .join('\n');
}
