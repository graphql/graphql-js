import { invariant } from "../jsutils/invariant.mjs";
import { memoize2 } from "../jsutils/memoize2.mjs";
import { OperationTypeNode } from "../language/ast.mjs";
import { GraphQLStreamDirective } from "../type/directives.mjs";
import { getDirectiveValues } from "./values.mjs";
export function getStreamUsage(validatedExecutionArgs, fieldDetailsList) {
    const directives = fieldDetailsList[0].node.directives;
    if (directives === undefined || directives.length === 0) {
        return;
    }
    return (getCachedStreamUsage(validatedExecutionArgs, fieldDetailsList) ?? undefined);
}
const getCachedStreamUsage = memoize2(readStreamUsage);
function readStreamUsage(validatedExecutionArgs, fieldDetailsList) {
    const { operation, variableValues } = validatedExecutionArgs;
    const stream = getDirectiveValues(GraphQLStreamDirective, fieldDetailsList[0].node, variableValues, fieldDetailsList[0].fragmentVariableValues);
    if (!stream || stream.if === false) {
        return null;
    }
    if (!(typeof stream.initialCount === 'number'))
        invariant(false, 'initialCount must be a number');
    if (!(stream.initialCount >= 0))
        invariant(false, 'initialCount must be a positive integer');
    if (!(operation.operation !== OperationTypeNode.SUBSCRIPTION))
        invariant(false, '`@stream` directive not supported on subscription operations. Disable `@stream` by setting the `if` argument to `false`.');
    const streamedFieldDetailsList = fieldDetailsList.map((fieldDetails) => ({
        node: fieldDetails.node,
        deferUsage: undefined,
        maxGroupsPerField: fieldDetails.maxGroupsPerField,
        fragmentVariableValues: fieldDetails.fragmentVariableValues,
    }));
    return {
        initialCount: stream.initialCount,
        label: typeof stream.label === 'string' ? stream.label : undefined,
        fieldDetailsList: streamedFieldDetailsList,
    };
}
//# sourceMappingURL=getStreamUsage.mjs.map