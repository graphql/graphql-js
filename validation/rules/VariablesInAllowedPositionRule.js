"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VariablesInAllowedPositionRule = VariablesInAllowedPositionRule;
const inspect_ts_1 = require("../../jsutils/inspect.js");
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
const kinds_ts_1 = require("../../language/kinds.js");
const definition_ts_1 = require("../../type/definition.js");
const typeComparators_ts_1 = require("../../utilities/typeComparators.js");
const typeFromAST_ts_1 = require("../../utilities/typeFromAST.js");
function VariablesInAllowedPositionRule(context) {
    const { definitions } = context.getDocument();
    let hasFragmentVariables;
    return {
        OperationDefinition: {
            leave(operation) {
                const variableDefinitions = operation.variableDefinitions ?? [];
                if (variableDefinitions.length === 0) {
                    hasFragmentVariables ??= definitions.some((definition) => definition.kind === kinds_ts_1.Kind.FRAGMENT_DEFINITION &&
                        (definition.variableDefinitions?.length ?? 0) > 0);
                    if (!hasFragmentVariables) {
                        return;
                    }
                }
                const varDefMap = new Map();
                for (const varDef of variableDefinitions) {
                    varDefMap.set(varDef.variable.name.value, varDef);
                }
                const usages = context.getRecursiveVariableUsages(operation);
                for (const usage of usages) {
                    const { node, type, fragmentVariableDefinition } = usage;
                    const varName = node.name.value;
                    const varDef = fragmentVariableDefinition ?? varDefMap.get(varName);
                    if (varDef && type) {
                        const schema = context.getSchema();
                        const varType = (0, typeFromAST_ts_1.typeFromAST)(schema, varDef.type);
                        if (varType &&
                            !allowedVariableUsage(schema, varType, varDef.defaultValue, type, usage.defaultValue)) {
                            context.reportError(new GraphQLError_ts_1.GraphQLError(`Variable "$${(0, inspect_ts_1.truncateString)(varName)}" of type "${varType}" used in position expecting type "${type}".`, { nodes: [varDef, node] }));
                        }
                        if (isOneOfFieldPosition(usage) && (0, definition_ts_1.isNullableType)(varType)) {
                            context.reportError(new GraphQLError_ts_1.GraphQLError(`Variable "$${(0, inspect_ts_1.truncateString)(varName)}" is of type "${varType}" but must be non-nullable to be used for OneOf Input Object "${(0, definition_ts_1.getNamedType)(usage.parentType)}".`, { nodes: [varDef, node] }));
                        }
                    }
                }
            },
        },
    };
}
function allowedVariableUsage(schema, varType, varDefaultValue, locationType, locationDefaultValue) {
    if ((0, definition_ts_1.isNonNullType)(locationType) && !(0, definition_ts_1.isNonNullType)(varType)) {
        const hasNonNullVariableDefaultValue = varDefaultValue != null && varDefaultValue.kind !== kinds_ts_1.Kind.NULL;
        const hasLocationDefaultValue = locationDefaultValue !== undefined;
        if (!hasNonNullVariableDefaultValue && !hasLocationDefaultValue) {
            return false;
        }
        const nullableLocationType = locationType.ofType;
        return (0, typeComparators_ts_1.isTypeSubTypeOf)(schema, varType, nullableLocationType);
    }
    return (0, typeComparators_ts_1.isTypeSubTypeOf)(schema, varType, locationType);
}
function isOneOfFieldPosition(usage) {
    const parentNamedType = (0, definition_ts_1.getNamedType)(usage.parentType);
    return (usage.isObjectField &&
        (0, definition_ts_1.isInputObjectType)(parentNamedType) &&
        parentNamedType.isOneOf);
}
//# sourceMappingURL=VariablesInAllowedPositionRule.js.map