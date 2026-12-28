import { truncateString } from "../jsutils/inspect.mjs";
import { GraphQLError } from "../error/GraphQLError.mjs";
import { print } from "../language/printer.mjs";
import { isInputType } from "../type/definition.mjs";
import { typeFromAST } from "../utilities/typeFromAST.mjs";
export function getVariableSignature(schema, varDefNode) {
    const varName = varDefNode.variable.name.value;
    const varType = typeFromAST(schema, varDefNode.type);
    if (!isInputType(varType)) {
        const varTypeStr = print(varDefNode.type);
        return new GraphQLError(`Variable "$${truncateString(varName)}" expected value of type "${varTypeStr}" which cannot be used as an input type.`, { nodes: varDefNode.type });
    }
    const defaultValue = varDefNode.defaultValue;
    return {
        name: varName,
        type: varType,
        default: defaultValue && { literal: defaultValue },
    };
}
//# sourceMappingURL=getVariableSignature.mjs.map