"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.printLocation = printLocation;
exports.printSourceLocation = printSourceLocation;
const location_ts_1 = require("./location.js");
function printLocation(location) {
    return printSourceLocation(location.source, (0, location_ts_1.getLocation)(location.source, location.start));
}
function printSourceLocation(source, sourceLocation) {
    const firstLineColumnOffset = source.locationOffset.column - 1;
    const firstLine = Math.max(1, sourceLocation.line - 1);
    const lines = (0, location_ts_1.getLineStartIndex)(source).getLines(firstLine, sourceLocation.line + 1);
    if (firstLine === 1) {
        lines[0] = ''.padStart(firstLineColumnOffset) + lines[0];
    }
    const lineIndex = sourceLocation.line - firstLine;
    const lineOffset = source.locationOffset.line - 1;
    const lineNum = sourceLocation.line + lineOffset;
    const columnOffset = sourceLocation.line === 1 ? firstLineColumnOffset : 0;
    const columnNum = sourceLocation.column + columnOffset;
    const locationStr = `${source.name}:${lineNum}:${columnNum}\n`;
    const locationLine = lines[lineIndex];
    if (locationLine.length > 120) {
        const chunkStart = (index) => {
            const offset = index * 80;
            return (locationLine.codePointAt(offset - 1) ?? 0) > 0xffff
                ? offset - 1
                : offset;
        };
        const lastSubLineIndex = Math.ceil(locationLine.length / 80) - 1;
        const column = Math.min(columnNum, locationLine.length);
        let subLineIndex = Math.floor((column - 1) / 80);
        if (column > chunkStart(subLineIndex + 1)) {
            ++subLineIndex;
        }
        const subLines = [];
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
    for (let i = 0; i < lines.length; ++i) {
        const line = lines[i];
        if (line.length > 320) {
            const start = line.slice(0, 160).replace(/[\uD800-\uDBFF]$/, '');
            const end = line.slice(-80).replace(/^[\uDC00-\uDFFF]/, '');
            lines[i] =
                start + omittedColumns(line.length - start.length - end.length) + end;
        }
    }
    return (locationStr +
        printPrefixedLines([
            [`${lineNum - 1} |`, lines[lineIndex - 1]],
            [`${lineNum} |`, locationLine],
            ['|', '^'.padStart(columnNum)],
            [`${lineNum + 1} |`, lines[lineIndex + 1]],
        ]));
}
function omittedColumns(count) {
    return `[...${count.toLocaleString('en-US')} columns omitted...]`;
}
function printPrefixedLines(lines) {
    const existingLines = lines.filter(([_, line]) => line !== undefined);
    const padLen = Math.max(...existingLines.map(([prefix]) => prefix.length));
    return existingLines
        .map(([prefix, line]) => prefix === '' ? line : prefix.padStart(padLen) + (line ? ' ' + line : ''))
        .join('\n');
}
//# sourceMappingURL=printLocation.js.map