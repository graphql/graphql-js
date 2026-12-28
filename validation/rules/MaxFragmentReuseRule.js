"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MaxFragmentReuseRule = MaxFragmentReuseRule;
const memoize1_ts_1 = require("../../jsutils/memoize1.js");
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
const kinds_ts_1 = require("../../language/kinds.js");
const directives_ts_1 = require("../../type/directives.js");
const getFragmentGraph_ts_1 = require("../getFragmentGraph.js");
function MaxFragmentReuseRule(context) {
    const limit = context.maxFragmentReuseWork;
    if (limit === Infinity) {
        return {};
    }
    const measure = (0, memoize1_ts_1.memoize1)(measureFragment);
    const firstUseWeight = (0, memoize1_ts_1.memoize1)((fragments) => {
        context.spendFragmentWork(fragments);
        let weight = 0;
        for (const fragment of fragments) {
            weight += measure(fragment.selectionSet);
        }
        return weight;
    });
    let expandedWeights;
    return {
        OperationDefinition(operation) {
            const spreads = context.getFragmentSpreads(operation.selectionSet);
            if (spreads.length === 0) {
                return;
            }
            expandedWeights ??= getExpandedWeights();
            const expanded = sumSpreadWeights(spreads, expandedWeights);
            if (expanded === undefined || expanded <= limit) {
                return;
            }
            const fragments = context.getRecursivelyReferencedFragments(operation);
            if (expanded - firstUseWeight(fragments) > limit) {
                context.reportError(new GraphQLError_ts_1.GraphQLError('Maximum fragment reuse exceeded', {
                    nodes: operation,
                }));
            }
        },
    };
    function getExpandedWeights() {
        const weights = new Map();
        for (const fragment of (0, getFragmentGraph_ts_1.getFragmentGraph)(context).dependencyOrder) {
            const body = fragment.selectionSet;
            const nested = sumSpreadWeights(context.getFragmentSpreads(body), weights);
            if (nested !== undefined) {
                weights.set(fragment, measure(body) + nested);
            }
        }
        return weights;
    }
    function sumSpreadWeights(spreads, weights) {
        let total = 0;
        for (const spread of spreads) {
            const fragment = context.getFragment(spread.name.value);
            if (fragment) {
                const weight = weights.get(fragment);
                if (weight === undefined) {
                    return undefined;
                }
                total += weight;
            }
        }
        return total;
    }
}
function measureFragment(set) {
    let weight = 0;
    const pending = [set];
    let node;
    while ((node = pending.pop())) {
        if (node.kind === kinds_ts_1.Kind.SELECTION_SET) {
            weight += node.selections.length;
            for (const selection of node.selections) {
                const { directives } = selection;
                if (directives && directives.length > 0) {
                    weight += measureDirectives(directives);
                }
                if (selection.kind !== kinds_ts_1.Kind.FRAGMENT_SPREAD && selection.selectionSet) {
                    pending.push(selection.selectionSet);
                }
                if (selection.kind !== kinds_ts_1.Kind.INLINE_FRAGMENT && selection.arguments) {
                    weight += selection.arguments.length;
                    for (const arg of selection.arguments) {
                        pushNonEmptyContainer(pending, arg.value);
                    }
                }
            }
        }
        else if (node.kind === kinds_ts_1.Kind.LIST) {
            weight += node.values.length;
            for (const value of node.values) {
                pushNonEmptyContainer(pending, value);
            }
        }
        else {
            weight += node.fields.length;
            for (const field of node.fields) {
                pushNonEmptyContainer(pending, field.value);
            }
        }
    }
    return weight;
}
function pushNonEmptyContainer(pending, value) {
    if ((value.kind === kinds_ts_1.Kind.LIST && value.values.length > 0) ||
        (value.kind === kinds_ts_1.Kind.OBJECT && value.fields.length > 0)) {
        pending.push(value);
    }
}
function measureDirectives(directives) {
    let weight = directives.length;
    for (const { name, arguments: args } of directives) {
        if (args &&
            (name.value === directives_ts_1.GraphQLSkipDirective.name ||
                name.value === directives_ts_1.GraphQLIncludeDirective.name ||
                name.value === directives_ts_1.GraphQLDeferDirective.name)) {
            weight += args.length;
        }
    }
    return weight;
}
//# sourceMappingURL=MaxFragmentReuseRule.js.map