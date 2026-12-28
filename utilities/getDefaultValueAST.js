"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDefaultValueAST = getDefaultValueAST;
const astFromValue_ts_1 = require("./astFromValue.js");
const valueToLiteral_ts_1 = require("./valueToLiteral.js");
function getDefaultValueAST(argOrInputField) {
    const { type, default: defaultInput, defaultValue } = argOrInputField;
    if (!defaultInput && defaultValue === undefined) {
        return;
    }
    let options;
    try {
        const literal = defaultInput
            ? (defaultInput.literal ?? (0, valueToLiteral_ts_1.valueToLiteral)(defaultInput.value, type))
            :
                (0, astFromValue_ts_1.astFromValue)(defaultValue, type);
        if (literal != null) {
            return literal;
        }
    }
    catch (cause) {
        options = { cause };
    }
    throw new Error(`Cannot convert default value for "${argOrInputField}" to a literal of type "${type}".`, options);
}
//# sourceMappingURL=getDefaultValueAST.js.map