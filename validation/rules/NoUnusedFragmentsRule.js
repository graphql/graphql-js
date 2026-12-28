"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NoUnusedFragmentsRule = NoUnusedFragmentsRule;
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
function NoUnusedFragmentsRule(context) {
    const fragmentDefs = [];
    return {
        FragmentDefinition(node) {
            fragmentDefs.push(node);
            return false;
        },
        Document: {
            leave() {
                if (fragmentDefs.length === 0) {
                    return;
                }
                const usedFragments = context.getRecursivelyReferencedFragmentsForOperations();
                if (usedFragments.length === fragmentDefs.length) {
                    return;
                }
                const usedNames = new Set(usedFragments.map((fragment) => fragment.name.value));
                for (const fragmentDef of fragmentDefs) {
                    const fragName = fragmentDef.name.value;
                    if (!usedNames.has(fragName)) {
                        context.reportError(new GraphQLError_ts_1.GraphQLError(`Fragment "${fragName}" is never used.`, {
                            nodes: fragmentDef,
                        }));
                    }
                }
            },
        },
    };
}
//# sourceMappingURL=NoUnusedFragmentsRule.js.map