"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.naturalCompare = naturalCompare;
function naturalCompare(aStr, bStr) {
    let i = 0;
    while (i < aStr.length && i < bStr.length) {
        const aChar = aStr.charCodeAt(i);
        const bChar = bStr.charCodeAt(i);
        let diff = aChar - bChar;
        ++i;
        if (isDigit(aChar) &&
            isDigit(bChar) &&
            aChar !== DIGIT_0 &&
            bChar !== DIGIT_0) {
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
function isDigit(code) {
    return DIGIT_0 <= code && code <= DIGIT_9;
}
//# sourceMappingURL=naturalCompare.js.map