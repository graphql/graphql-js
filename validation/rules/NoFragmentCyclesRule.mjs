import { truncateString } from "../../jsutils/inspect.mjs";
import { GraphQLError } from "../../error/GraphQLError.mjs";
import { getFragmentGraph } from "../getFragmentGraph.mjs";
export function NoFragmentCyclesRule(context) {
    return {
        OperationDefinition: () => false,
        FragmentDefinition(node) {
            const cycles = getFragmentGraph(context).cyclesByRoot.get(node);
            for (const { spread, via, truncated } of cycles ?? []) {
                const spreadName = truncateString(spread.name.value);
                const viaPath = via
                    .map((s) => '"' + truncateString(s.name.value) + '"')
                    .join(', ');
                context.reportError(new GraphQLError(`Cannot spread fragment "${spreadName}" within itself` +
                    (viaPath !== '' ? ` via ${viaPath}` : '') +
                    (truncated ? ', ...' : '.'), { nodes: [...via, spread] }));
            }
            return false;
        },
    };
}
//# sourceMappingURL=NoFragmentCyclesRule.mjs.map