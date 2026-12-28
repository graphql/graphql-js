import { truncateString } from "../../jsutils/inspect.mjs";
import { GraphQLError } from "../../error/GraphQLError.mjs";
export function NoUndefinedVariablesRule(context) {
    return {
        OperationDefinition(operation) {
            const usages = context.getRecursiveVariableUsages(operation);
            if (usages.length === 0) {
                return;
            }
            const definedNames = new Set();
            for (const varDef of operation.variableDefinitions ?? []) {
                definedNames.add(varDef.variable.name.value);
            }
            for (const { node, fragmentVariableDefinition } of usages) {
                if (fragmentVariableDefinition) {
                    continue;
                }
                const varName = node.name.value;
                if (!definedNames.has(varName)) {
                    const printedName = truncateString(varName);
                    context.reportError(new GraphQLError(operation.name
                        ? `Variable "$${printedName}" is not defined by operation "${truncateString(operation.name.value)}".`
                        : `Variable "$${printedName}" is not defined.`, { nodes: [node, operation] }));
                }
            }
        },
    };
}
//# sourceMappingURL=NoUndefinedVariablesRule.mjs.map