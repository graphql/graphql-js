"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NoUndefinedVariablesRule = NoUndefinedVariablesRule;
const inspect_ts_1 = require("../../jsutils/inspect.js");
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
function NoUndefinedVariablesRule(context) {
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
                    const printedName = (0, inspect_ts_1.truncateString)(varName);
                    context.reportError(new GraphQLError_ts_1.GraphQLError(operation.name
                        ? `Variable "$${printedName}" is not defined by operation "${(0, inspect_ts_1.truncateString)(operation.name.value)}".`
                        : `Variable "$${printedName}" is not defined.`, { nodes: [node, operation] }));
                }
            }
        },
    };
}
//# sourceMappingURL=NoUndefinedVariablesRule.js.map