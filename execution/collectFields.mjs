import { AccumulatorMap } from "../jsutils/AccumulatorMap.mjs";
import { memoize3 } from "../jsutils/memoize3.mjs";
import { SuggestionBudget } from "../jsutils/suggestionList.mjs";
import { Kind } from "../language/kinds.mjs";
import { isAbstractType } from "../type/definition.mjs";
import { GraphQLDeferDirective, GraphQLIncludeDirective, GraphQLSkipDirective, } from "../type/directives.mjs";
import { typeFromAST } from "../utilities/typeFromAST.mjs";
import { getArgumentValues, getFragmentVariableValues } from "./values.mjs";
export const DEFAULT_MAX_GROUPS_PER_FIELD = 100;
const MAX_DEFERRED_VISITS_PER_FRAGMENT = 100;
export function collectFields(schema, fragments, variableValues, runtimeType, selectionSet, hideSuggestions, forSubscriptionValidation = false, visit = visitSelectionSets, suggestionBudget = new SuggestionBudget()) {
    const groupedFieldSet = new AccumulatorMap();
    const newDeferUsages = [];
    const context = {
        schema,
        fragments,
        variableValues,
        runtimeType,
        visitedFragmentNames: new Map(),
        hideSuggestions,
        suggestionBudget,
        forbiddenDirectiveInstances: [],
        forSubscriptionValidation,
    };
    visit(context, selectionSet, groupedFieldSet, newDeferUsages);
    return {
        groupedFieldSet,
        newDeferUsages: finishDeferUsages(groupedFieldSet, newDeferUsages, context.inlineNewDefers),
        forbiddenDirectiveInstances: context.forbiddenDirectiveInstances,
    };
}
export function createSubfieldCollector(suggestionBudget) {
    return memoize3((args, returnType, fieldDetailsList) => collectSubfields(args.schema, args.fragments, args.variableValues, returnType, fieldDetailsList, args.hideSuggestions, suggestionBudget));
}
export function collectSubfields(schema, fragments, variableValues, returnType, fieldDetailsList, hideSuggestions, suggestionBudget = new SuggestionBudget()) {
    const context = {
        schema,
        fragments,
        variableValues,
        runtimeType: returnType,
        visitedFragmentNames: new Map(),
        hideSuggestions,
        suggestionBudget,
        forbiddenDirectiveInstances: [],
        forSubscriptionValidation: false,
    };
    const subGroupedFieldSet = new AccumulatorMap();
    const newDeferUsages = [];
    for (const fieldDetail of fieldDetailsList) {
        const selectionSet = fieldDetail.node.selectionSet;
        if (selectionSet) {
            const { deferUsage, fragmentVariableValues } = fieldDetail;
            visitSelectionSets(context, selectionSet, subGroupedFieldSet, newDeferUsages, deferUsage, fragmentVariableValues, undefined, fieldDetail);
        }
    }
    return {
        groupedFieldSet: subGroupedFieldSet,
        newDeferUsages: finishDeferUsages(subGroupedFieldSet, newDeferUsages, context.inlineNewDefers),
    };
}
export function visitSelectionSets(context, selectionSet, groupedFieldSet, newDeferUsages, deferUsage, fragmentVariableValues, recurse = visitSelectionSets, parentField) {
    const { schema, fragments, variableValues, runtimeType, visitedFragmentNames, hideSuggestions, suggestionBudget, } = context;
    const maxGroupsPerField = parentField?.maxGroupsPerField;
    for (const selection of selectionSet.selections) {
        switch (selection.kind) {
            case Kind.FIELD: {
                if (!shouldIncludeNode(context, selection, variableValues, fragmentVariableValues)) {
                    continue;
                }
                groupedFieldSet.add(getFieldEntryKey(selection), {
                    node: selection,
                    deferUsage,
                    maxGroupsPerField,
                    fragmentVariableValues,
                });
                break;
            }
            case Kind.INLINE_FRAGMENT: {
                if (!shouldIncludeNode(context, selection, variableValues, fragmentVariableValues) ||
                    !doesFragmentConditionMatch(schema, selection, runtimeType)) {
                    continue;
                }
                const newDeferUsage = getDeferUsage(context, fragmentVariableValues, selection, deferUsage);
                if (newDeferUsage) {
                    newDeferUsages.push(newDeferUsage);
                }
                recurse(context, selection.selectionSet, groupedFieldSet, newDeferUsages, newDeferUsage ?? deferUsage, fragmentVariableValues, recurse, parentField);
                break;
            }
            case Kind.FRAGMENT_SPREAD: {
                const fragName = selection.name.value;
                if (!shouldIncludeNode(context, selection, variableValues, fragmentVariableValues)) {
                    continue;
                }
                const fragment = fragments[fragName];
                if (fragment == null ||
                    !doesFragmentConditionMatch(schema, fragment.definition, runtimeType)) {
                    continue;
                }
                const newDeferUsage = getDeferUsage(context, fragmentVariableValues, selection, deferUsage);
                let fragmentDeferUsage = newDeferUsage ?? deferUsage;
                let visitedDeferSet = visitedFragmentNames.get(fragName);
                if (!visitedDeferSet) {
                    visitedDeferSet = new Set();
                    visitedFragmentNames.set(fragName, visitedDeferSet);
                }
                if (visitedDeferSet.has(null)) {
                    continue;
                }
                if (fragmentDeferUsage &&
                    visitedDeferSet.size >=
                        Math.min(MAX_DEFERRED_VISITS_PER_FRAGMENT, maxGroupsPerField ?? Infinity) &&
                    !visitedDeferSet.has(fragmentDeferUsage.directiveNode)) {
                    context.inlineNewDefers = true;
                }
                if (context.inlineNewDefers) {
                    fragmentDeferUsage = parentField?.deferUsage;
                }
                if (fragmentDeferUsage &&
                    visitedDeferSet.has(fragmentDeferUsage.directiveNode)) {
                    continue;
                }
                if (newDeferUsage && fragmentDeferUsage === newDeferUsage) {
                    newDeferUsages.push(newDeferUsage);
                }
                visitedDeferSet.add(fragmentDeferUsage?.directiveNode ?? null);
                const fragmentVariableSignatures = fragment.variableSignatures;
                let newFragmentVariableValues;
                if (fragmentVariableSignatures) {
                    newFragmentVariableValues = getFragmentVariableValues(selection, fragmentVariableSignatures, variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget);
                }
                recurse(context, fragment.definition.selectionSet, groupedFieldSet, newDeferUsages, fragmentDeferUsage, newFragmentVariableValues, recurse, parentField);
                break;
            }
        }
    }
}
function finishDeferUsages(fields, newDeferUsages, inlineNewDefers = false) {
    if (newDeferUsages.length === 0 ||
        (!inlineNewDefers && !hasExcessGroups(fields))) {
        return newDeferUsages;
    }
    const oldParentByUsage = new Map();
    for (const usage of newDeferUsages) {
        const parent = usage.parentDeferUsage;
        oldParentByUsage.set(usage, parent && oldParentByUsage.has(parent)
            ? oldParentByUsage.get(parent)
            : parent);
    }
    for (const group of fields.values()) {
        for (const field of group) {
            if (field.deferUsage && oldParentByUsage.has(field.deferUsage)) {
                field.deferUsage = oldParentByUsage.get(field.deferUsage);
            }
        }
    }
    return [];
}
function hasExcessGroups(fields) {
    for (const group of fields.values()) {
        const maxGroups = group[0].maxGroupsPerField ?? DEFAULT_MAX_GROUPS_PER_FIELD;
        if (group.length > maxGroups &&
            countDeferGroups(group, maxGroups) > maxGroups) {
            return true;
        }
    }
    return false;
}
export function countDeferGroups(fields, limit = Infinity) {
    const usages = new Set();
    for (const { deferUsage } of fields) {
        usages.add(deferUsage);
        if (usages.size > limit) {
            break;
        }
    }
    return usages.size;
}
function getDeferUsage(context, fragmentVariableValues, node, parentDeferUsage) {
    if (context.forSubscriptionValidation) {
        return;
    }
    const directiveNode = node.directives?.find((directive) => directive.name.value === GraphQLDeferDirective.name);
    if (!directiveNode) {
        return;
    }
    const defer = getArgumentValues(GraphQLDeferDirective, directiveNode, context.variableValues, fragmentVariableValues);
    if (defer.if === false || context.inlineNewDefers) {
        return;
    }
    const parentJump = parentDeferUsage?.jump;
    const nextJump = parentJump?.jump;
    return {
        label: typeof defer.label === 'string' ? defer.label : undefined,
        directiveNode,
        parentDeferUsage,
        depth: (parentDeferUsage?.depth ?? 0) + 1,
        jump: parentDeferUsage &&
            parentJump &&
            nextJump &&
            parentDeferUsage.depth - parentJump.depth ===
                parentJump.depth - nextJump.depth
            ? nextJump
            : parentDeferUsage,
    };
}
function shouldIncludeNode(context, node, variableValues, fragmentVariableValues) {
    const skipDirectiveNode = node.directives?.find((directive) => directive.name.value === GraphQLSkipDirective.name);
    if (skipDirectiveNode && context.forSubscriptionValidation) {
        context.forbiddenDirectiveInstances.push(skipDirectiveNode);
        return false;
    }
    const skip = skipDirectiveNode
        ? getArgumentValues(GraphQLSkipDirective, skipDirectiveNode, variableValues, fragmentVariableValues, context.hideSuggestions)
        : undefined;
    if (skip?.if === true) {
        return false;
    }
    const includeDirectiveNode = node.directives?.find((directive) => directive.name.value === GraphQLIncludeDirective.name);
    if (includeDirectiveNode && context.forSubscriptionValidation) {
        context.forbiddenDirectiveInstances.push(includeDirectiveNode);
        return false;
    }
    const include = includeDirectiveNode
        ? getArgumentValues(GraphQLIncludeDirective, includeDirectiveNode, variableValues, fragmentVariableValues, context.hideSuggestions)
        : undefined;
    if (include?.if === false) {
        return false;
    }
    return true;
}
function doesFragmentConditionMatch(schema, fragment, type) {
    const typeConditionNode = fragment.typeCondition;
    if (!typeConditionNode) {
        return true;
    }
    const conditionalType = typeFromAST(schema, typeConditionNode);
    if (conditionalType === type) {
        return true;
    }
    if (isAbstractType(conditionalType)) {
        return schema.isSubType(conditionalType, type);
    }
    return false;
}
function getFieldEntryKey(node) {
    return node.alias ? node.alias.value : node.name.value;
}
//# sourceMappingURL=collectFields.mjs.map