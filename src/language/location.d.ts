import { Source } from './source';

/**
 * Represents a location in a Source.
 */
export interface SourceLocation {
  readonly line: number;
  readonly column: number;
}

/**
 * Takes a Source and a UTF-16 code unit offset, and returns the corresponding
 * line and column as a SourceLocation.
 */
export function getLocation(source: Source, position: number): SourceLocation;

/** @internal */
export function getLocations(
  locations: ReadonlyArray<{ source: Source; start: number }>,
): Array<SourceLocation>;

/** @internal */
export function getLineStartIndex(
  source: Source,
): {
  body: string;
  getLocation: (position: number) => SourceLocation;
  getLines: (firstLine: number, lastLine: number) => Array<string>;
};
