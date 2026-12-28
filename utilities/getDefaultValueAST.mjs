import { astFromValue } from "./astFromValue.mjs";
import { valueToLiteral } from "./valueToLiteral.mjs";
export function getDefaultValueAST(argOrInputField) {
    const { type, default: defaultInput, defaultValue } = argOrInputField;
    if (!defaultInput && defaultValue === undefined) {
        return;
    }
    let options;
    try {
        const literal = defaultInput
            ? (defaultInput.literal ?? valueToLiteral(defaultInput.value, type))
            :
                astFromValue(defaultValue, type);
        if (literal != null) {
            return literal;
        }
    }
    catch (cause) {
        options = { cause };
    }
    throw new Error(`Cannot convert default value for "${argOrInputField}" to a literal of type "${type}".`, options);
}
//# sourceMappingURL=getDefaultValueAST.mjs.map