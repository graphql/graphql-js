import { truncateString } from "../../jsutils/inspect.mjs";
import { GraphQLError } from "../../error/GraphQLError.mjs";
export function NoUnusedVariablesRule(context) {
    return {
        FragmentDefinition(fragment) {
            const { variableDefinitions } = fragment;
            if (!variableDefinitions || variableDefinitions.length === 0) {
                return;
            }
            const usages = context.getVariableUsages(fragment);
            const argumentNameUsed = new Set(usages.map(({ node }) => node.name.value));
            for (const varDef of variableDefinitions) {
                const argName = varDef.variable.name.value;
                if (!argumentNameUsed.has(argName)) {
                    context.reportError(new GraphQLError(`Variable "$${truncateString(argName)}" is never used in fragment "${truncateString(fragment.name.value)}".`, { nodes: varDef }));
                }
            }
        },
        OperationDefinition(operation) {
            const { variableDefinitions } = operation;
            if (!variableDefinitions || variableDefinitions.length === 0) {
                return;
            }
            const usages = context.getRecursiveVariableUsages(operation);
            const operationVariableNameUsed = new Set();
            for (const { node, fragmentVariableDefinition } of usages) {
                const varName = node.name.value;
                if (!fragmentVariableDefinition) {
                    operationVariableNameUsed.add(varName);
                }
            }
            for (const variableDef of variableDefinitions) {
                const variableName = variableDef.variable.name.value;
                if (!operationVariableNameUsed.has(variableName)) {
                    const printedName = truncateString(variableName);
                    context.reportError(new GraphQLError(operation.name
                        ? `Variable "$${printedName}" is never used in operation "${truncateString(operation.name.value)}".`
                        : `Variable "$${printedName}" is never used.`, { nodes: variableDef }));
                }
            }
        },
    };
}
//# sourceMappingURL=NoUnusedVariablesRule.mjs.map