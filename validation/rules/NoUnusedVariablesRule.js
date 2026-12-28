"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NoUnusedVariablesRule = NoUnusedVariablesRule;
const inspect_ts_1 = require("../../jsutils/inspect.js");
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
function NoUnusedVariablesRule(context) {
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
                    context.reportError(new GraphQLError_ts_1.GraphQLError(`Variable "$${(0, inspect_ts_1.truncateString)(argName)}" is never used in fragment "${(0, inspect_ts_1.truncateString)(fragment.name.value)}".`, { nodes: varDef }));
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
                    const printedName = (0, inspect_ts_1.truncateString)(variableName);
                    context.reportError(new GraphQLError_ts_1.GraphQLError(operation.name
                        ? `Variable "$${printedName}" is never used in operation "${(0, inspect_ts_1.truncateString)(operation.name.value)}".`
                        : `Variable "$${printedName}" is never used.`, { nodes: variableDef }));
                }
            }
        },
    };
}
//# sourceMappingURL=NoUnusedVariablesRule.js.map