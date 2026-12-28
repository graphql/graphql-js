"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NoFragmentCyclesRule = NoFragmentCyclesRule;
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
const getFragmentGraph_ts_1 = require("../getFragmentGraph.js");
function NoFragmentCyclesRule(context) {
    return {
        OperationDefinition: () => false,
        FragmentDefinition(node) {
            const cycles = (0, getFragmentGraph_ts_1.getFragmentGraph)(context).cyclesByRoot.get(node);
            for (const { spread, via, truncated } of cycles ?? []) {
                const spreadName = spread.name.value;
                const viaPath = via.map((s) => '"' + s.name.value + '"').join(', ');
                context.reportError(new GraphQLError_ts_1.GraphQLError(`Cannot spread fragment "${spreadName}" within itself` +
                    (viaPath !== '' ? ` via ${viaPath}` : '') +
                    (truncated ? ', ...' : '.'), { nodes: [...via, spread] }));
            }
            return false;
        },
    };
}
//# sourceMappingURL=NoFragmentCyclesRule.js.map