"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getLocation = getLocation;
exports.getLocations = getLocations;
exports.getLineStartIndex = getLineStartIndex;
const lineStartIndexes = new WeakMap();
function getLocation(source, position) {
    return getLineStartIndex(source).getLocation(position);
}
function getLocations(locations) {
    return locations.map(({ source, start }) => getLocation(source, start));
}
function getLineStartIndex(source) {
    const { body } = source;
    let index = lineStartIndexes.get(source);
    if (index?.body !== body) {
        index = new LineStartIndex(body);
        lineStartIndexes.set(source, index);
    }
    return index;
}
class LineStartIndex {
    constructor(body) {
        this.lineStarts = [0];
        this.lineEndings = /\r\n|[\n\r]/g;
        this.body = body;
    }
    getLocation(position) {
        const line = this.getLineNumber(position);
        return { line, column: position + 1 - this.lineStarts[line - 1] };
    }
    getLines(firstLine, lastLine) {
        const { body, lineStarts, lineEndings } = this;
        while (lineStarts.length <= lastLine &&
            lineEndings.lastIndex < body.length) {
            this.scanNextLine();
        }
        const lines = [];
        const lastAvailableLine = Math.min(lastLine, lineStarts.length);
        for (let line = firstLine; line <= lastAvailableLine; ++line) {
            let end = lineStarts[line];
            if (end !== undefined) {
                end -= body.endsWith('\r\n', end) ? 2 : 1;
            }
            lines.push(body.slice(lineStarts[line - 1], end));
        }
        return lines;
    }
    getLineNumber(position) {
        const { body, lineStarts, lineEndings } = this;
        const penultimateLineStart = lineStarts.at(-2) ?? 0;
        if (position >= penultimateLineStart) {
            const end = Math.min(position, body.length);
            while (lineEndings.lastIndex < end) {
                this.scanNextLine();
            }
            const lastLine = lineStarts.length;
            return position < lineStarts[lastLine - 1] ? lastLine - 1 : lastLine;
        }
        let low = 1;
        let high = Math.max(1, lineStarts.length - 2);
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (lineStarts[mid] <= position) {
                low = mid + 1;
            }
            else {
                high = mid;
            }
        }
        return low;
    }
    scanNextLine() {
        const { body, lineStarts, lineEndings } = this;
        if (lineEndings.test(body)) {
            lineStarts.push(lineEndings.lastIndex);
        }
        else {
            lineEndings.lastIndex = body.length;
        }
    }
}
//# sourceMappingURL=location.js.map