"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OverlappingFieldsCanBeMergedRule = OverlappingFieldsCanBeMergedRule;
const AccumulatorMap_ts_1 = require("../../jsutils/AccumulatorMap.js");
const inspect_ts_1 = require("../../jsutils/inspect.js");
const memoize1_ts_1 = require("../../jsutils/memoize1.js");
const memoize3_ts_1 = require("../../jsutils/memoize3.js");
const GraphQLError_ts_1 = require("../../error/GraphQLError.js");
const ast_ts_1 = require("../../language/ast.js");
const kinds_ts_1 = require("../../language/kinds.js");
const printer_ts_1 = require("../../language/printer.js");
const definition_ts_1 = require("../../type/definition.js");
const typeFromAST_ts_1 = require("../../utilities/typeFromAST.js");
const getFragmentGraph_ts_1 = require("../getFragmentGraph.js");
const validationAbortedError_ts_1 = require("../validationAbortedError.js");
const MAX_CONFLICT_DETAIL_LENGTH = 1000;
const MAX_CONFLICT_NODES = 20;
const MAX_FRAGMENT_ARGUMENT_SIZE = 256;
const MAX_COMPLEXITY_BUDGET = 500_000;
function OverlappingFieldsCanBeMergedRule(validationContext) {
    const ruleContext = {
        comparedSelectionsAndFragmentPairs: new OrderedPairSet(),
        comparedFragmentPairs: new PairSet(),
        cachedCollectFieldsResults: new Map(),
        valueInfoByNode: new Map(),
        fragmentSpreadInfoByKey: new Map(),
        hasOnlyCompatibleSimpleFields: (0, memoize1_ts_1.memoize1)((fields) => fields.every((field) => areCompatibleSimpleFields(ruleContext, fields[0], field))),
        remainingComplexityBudget: MAX_COMPLEXITY_BUDGET,
    };
    let fragmentScope;
    return {
        FragmentDefinition: {
            enter(node) {
                const fragmentName = node.name.value;
                const fragmentSignature = validationContext.getFragmentSignatureByName()(fragmentName);
                fragmentScope =
                    fragmentSignature && fragmentSignature.variableDefinitions.size !== 0
                        ? fragmentSignature
                        : undefined;
            },
            leave() {
                fragmentScope = undefined;
            },
        },
        SelectionSet(selectionSet, _key, parent) {
            if (parent && 'kind' in parent && parent.kind === kinds_ts_1.Kind.INLINE_FRAGMENT) {
                return;
            }
            if (selectionSet.selections.length <= 1 &&
                selectionSet.selections[0]?.kind !== kinds_ts_1.Kind.INLINE_FRAGMENT) {
                return;
            }
            const conflicts = findConflictsWithinSelectionSet(validationContext, ruleContext, validationContext.getParentType(), selectionSet, fragmentScope);
            for (const { responseName, reason, fields1, fields2 } of conflicts) {
                validationContext.reportError(new GraphQLError_ts_1.GraphQLError(`Fields "${maybeAbbreviate(responseName)}" conflict because ${reason}. Use different aliases on the fields to fetch both if this was intentional.`, { nodes: fields1.concat(fields2) }));
            }
        },
    };
}
function findConflictsWithinSelectionSet(validationContext, ruleContext, parentType, selectionSet, scope) {
    const conflicts = [];
    const collectFieldsResult = collectFields(validationContext, ruleContext, parentType, selectionSet);
    collectConflictsWithin(validationContext, ruleContext, conflicts, collectFieldsResult, scope);
    if (collectFieldsResult.spreads.length !== 0 &&
        (collectFieldsResult.groupedFieldSet.size !== 0 ||
            collectFieldsResult.spreads.length > 1)) {
        const selections = getScopedSelections(ruleContext, collectFieldsResult, scope);
        forEachPairWithin(selections.spreadsByName, (_name, first, second) => collectSpreadConflict(validationContext, ruleContext, first, scope, second, scope), hasOnlySimpleSpreads);
        const { scopedFragments } = selections;
        for (let i = 0; i < scopedFragments.length; i++) {
            collectConflictsBetweenSelectionsAndFragment(validationContext, ruleContext, conflicts, false, selections, scopedFragments[i]);
            for (let j = i + 1; j < scopedFragments.length; j++) {
                collectConflictsBetweenFragments(validationContext, ruleContext, conflicts, false, scopedFragments[i], scopedFragments[j]);
            }
        }
    }
    return conflicts;
}
function collectConflictsBetweenSelectionsAndFragment(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections, fragment) {
    spendComplexityBudget(ruleContext, 1);
    if (selections.fields.size === 0 &&
        (areMutuallyExclusive || selections.spreadsByName.size === 0)) {
        return;
    }
    const comparedPairs = ruleContext.comparedSelectionsAndFragmentPairs;
    if (comparedPairs.has(selections, fragment, areMutuallyExclusive)) {
        return;
    }
    comparedPairs.add(selections, fragment, areMutuallyExclusive);
    const fragmentSelections = collectFragmentSelections(validationContext, ruleContext, fragment);
    if (selections === fragmentSelections) {
        return;
    }
    collectConflictsBetween(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections, fragmentSelections);
    for (const referencedFragment of fragmentSelections.scopedFragments) {
        collectConflictsBetweenSelectionsAndFragment(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections, referencedFragment);
    }
}
function collectConflictsBetweenFragments(validationContext, ruleContext, conflicts, areMutuallyExclusive, firstFragment, secondFragment) {
    spendComplexityBudget(ruleContext, 2);
    if (firstFragment.definition === secondFragment.definition) {
        return;
    }
    const { comparedFragmentPairs } = ruleContext;
    if (comparedFragmentPairs.has(firstFragment, secondFragment, areMutuallyExclusive)) {
        return;
    }
    comparedFragmentPairs.add(firstFragment, secondFragment, areMutuallyExclusive);
    const selections1 = collectFragmentSelections(validationContext, ruleContext, firstFragment);
    const selections2 = collectFragmentSelections(validationContext, ruleContext, secondFragment);
    collectConflictsBetween(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections1, selections2);
    for (const referencedFragment2 of selections2.scopedFragments) {
        collectConflictsBetweenFragments(validationContext, ruleContext, conflicts, areMutuallyExclusive, firstFragment, referencedFragment2);
    }
    for (const referencedFragment1 of selections1.scopedFragments) {
        collectConflictsBetweenFragments(validationContext, ruleContext, conflicts, areMutuallyExclusive, referencedFragment1, secondFragment);
    }
}
function findConflictsBetweenSubSelectionSets(validationContext, ruleContext, areMutuallyExclusive, parentType1, selectionSet1, scope1, parentType2, selectionSet2, scope2) {
    const conflicts = [];
    const collectFieldsResult1 = collectFields(validationContext, ruleContext, parentType1, selectionSet1);
    const selections1 = getScopedSelections(ruleContext, collectFieldsResult1, scope1);
    const collectFieldsResult2 = collectFields(validationContext, ruleContext, parentType2, selectionSet2);
    const selections2 = getScopedSelections(ruleContext, collectFieldsResult2, scope2);
    collectConflictsBetween(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections1, selections2);
    for (const fragment2 of selections2.scopedFragments) {
        collectConflictsBetweenSelectionsAndFragment(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections1, fragment2);
    }
    for (const fragment1 of selections1.scopedFragments) {
        collectConflictsBetweenSelectionsAndFragment(validationContext, ruleContext, conflicts, areMutuallyExclusive, selections2, fragment1);
    }
    for (const fragment1 of selections1.scopedFragments) {
        for (const fragment2 of selections2.scopedFragments) {
            collectConflictsBetweenFragments(validationContext, ruleContext, conflicts, areMutuallyExclusive, fragment1, fragment2);
        }
    }
    return conflicts;
}
function collectConflictsWithin(validationContext, ruleContext, conflicts, collectFieldsResult, scope) {
    forEachPairWithin(collectFieldsResult.groupedFieldSet, (responseName, field1, field2) => {
        const conflict = findConflict(validationContext, ruleContext, false, responseName, field1, scope, field2, scope);
        if (conflict) {
            conflicts.push(conflict);
        }
    }, ruleContext.hasOnlyCompatibleSimpleFields);
}
function forEachPairWithin(groups, visit, canSkipGroup) {
    for (const [name, selections] of groups) {
        if (selections.length < 2 || canSkipGroup(selections)) {
            continue;
        }
        for (let i = 0; i < selections.length; i++) {
            for (let j = i + 1; j < selections.length; j++) {
                visit(name, selections[i], selections[j]);
            }
        }
    }
}
function collectConflictsBetween(validationContext, ruleContext, conflicts, parentFieldsAreMutuallyExclusive, first, second) {
    forEachPairBetween(ruleContext, first.fields, second.fields, (responseName, field1, field2) => {
        const conflict = findConflict(validationContext, ruleContext, parentFieldsAreMutuallyExclusive, responseName, field1, first.scope, field2, second.scope);
        if (conflict) {
            conflicts.push(conflict);
        }
    }, (left, right) => areCompatibleSimpleFields(ruleContext, left[0], right[0]) &&
        (left.length === 1 || ruleContext.hasOnlyCompatibleSimpleFields(left)) &&
        (right.length === 1 || ruleContext.hasOnlyCompatibleSimpleFields(right)));
    if (!parentFieldsAreMutuallyExclusive) {
        forEachPairBetween(ruleContext, first.spreadsByName, second.spreadsByName, (_name, spread1, spread2) => collectSpreadConflict(validationContext, ruleContext, spread1, first.scope, spread2, second.scope), (left, right) => hasOnlySimpleSpreads(left) && hasOnlySimpleSpreads(right));
    }
}
function forEachPairBetween(ruleContext, first, second, visit, canSkipGroups) {
    if (first.size === 0 || second.size === 0) {
        return;
    }
    const overlaps = getOverlappingGroups(ruleContext, first, second);
    for (const group of overlaps) {
        if (canSkipGroups(group.first, group.second)) {
            spendComplexityBudget(ruleContext, 1);
            continue;
        }
        for (const selection1 of group.first) {
            for (const selection2 of group.second) {
                visit(group.name, selection1, selection2);
            }
        }
    }
}
function getOverlappingGroups(ruleContext, first, second) {
    const cache = (first.overlaps ??= new Map());
    const cached = cache.get(second);
    if (cached !== undefined) {
        return cached;
    }
    const overlaps = [];
    for (const [name, selections] of first) {
        spendComplexityBudget(ruleContext, 1);
        const other = second.get(name);
        if (other !== undefined) {
            overlaps.push({ name, first: selections, second: other });
        }
    }
    cache.set(second, overlaps);
    return overlaps;
}
function isSimpleSpread(spread) {
    return spread.arguments === undefined;
}
const hasOnlySimpleSpreads = (0, memoize1_ts_1.memoize1)((group) => group.every(isSimpleSpread));
function collectSpreadConflict(validationContext, ruleContext, first, firstScope, second, secondScope) {
    spendComplexityBudget(ruleContext, 1);
    const comparison = compareSpreadArguments(ruleContext, first, second);
    if (!sameArguments(ruleContext, comparison, firstScope, secondScope)) {
        const reason = comparison.sameStructure
            ? 'reference variables from different scopes'
            : 'have different fragment arguments';
        reportSpreadConflict(validationContext, ruleContext, first.node, second.node, reason);
    }
}
const compareSpreadArguments = (0, memoize3_ts_1.memoize3)((ruleContext, first, second) => compareArguments(ruleContext, first.arguments, second.arguments));
function reportSpreadConflict(validationContext, ruleContext, node1, node2, reason) {
    const reported = (ruleContext.reportedSpreadPairs ??= new PairSet());
    if (reported.has(node1, node2)) {
        return;
    }
    reported.add(node1, node2);
    validationContext.reportError(new GraphQLError_ts_1.GraphQLError(`Spreads "${maybeAbbreviate(node1.name.value)}" conflict because ${getFragmentSpreadDescription(ruleContext, node1)} and ${getFragmentSpreadDescription(ruleContext, node2)} ${reason}.`, { nodes: [node1, node2] }));
}
function areCompatibleSimpleFields(ruleContext, first, second) {
    if (!first.isSimpleLeaf ||
        !second.isSimpleLeaf ||
        first.node.name.value !== second.node.name.value) {
        return false;
    }
    const type1 = first.definition?.type;
    const type2 = second.definition?.type;
    return type1 === undefined || type2 === undefined
        ? type1 === type2
        : !doTypesConflict(ruleContext, type1, type2);
}
function findConflict(validationContext, ruleContext, parentFieldsAreMutuallyExclusive, responseName, fieldDetails1, scope1, fieldDetails2, scope2) {
    const { parentType: parentType1, node: node1, definition: def1, streamDirective: streamDirective1, } = fieldDetails1;
    const { parentType: parentType2, node: node2, definition: def2, streamDirective: streamDirective2, } = fieldDetails2;
    const areMutuallyExclusive = parentFieldsAreMutuallyExclusive ||
        (parentType1 !== parentType2 &&
            (0, definition_ts_1.isObjectType)(parentType1) &&
            (0, definition_ts_1.isObjectType)(parentType2));
    spendComplexityBudget(ruleContext, 2);
    if (areCompatibleSimpleFields(ruleContext, fieldDetails1, fieldDetails2)) {
        return;
    }
    const fieldInfo1 = getFieldInfo(fieldDetails1);
    const fieldInfo2 = getFieldInfo(fieldDetails2);
    let comparison = fieldInfo1.comparisons.get(fieldInfo2);
    if (comparison === undefined) {
        comparison = {};
        fieldInfo1.comparisons.set(fieldInfo2, comparison);
    }
    if (!areMutuallyExclusive) {
        const name1 = node1.name.value;
        const name2 = node2.name.value;
        const sameName = (comparison.sameName ??= name1 === name2);
        if (!sameName) {
            return {
                responseName,
                reason: `"${maybeAbbreviate(name1)}" and "${maybeAbbreviate(name2)}" are different fields`,
                fields1: [node1],
                fields2: [node2],
            };
        }
        const comparedArguments = (comparison.arguments ??= compareArguments(ruleContext, fieldInfo1.arguments, fieldInfo2.arguments));
        if (!sameArguments(ruleContext, comparedArguments, scope1, scope2)) {
            let reason = 'they have differing arguments';
            if (comparedArguments.sameStructure) {
                reason =
                    scope1 && scope1.definition === scope2?.definition
                        ? `their arguments use a variable from spreads of "${maybeAbbreviate(scope1.definition.name.value)}" with different fragment arguments`
                        : 'their arguments reference variables from different scopes';
            }
            return {
                responseName,
                reason,
                fields1: [node1],
                fields2: [node2],
            };
        }
    }
    if (streamDirective1 || streamDirective2) {
        let reason = 'they have overlapping stream directives';
        if (streamDirective1 && streamDirective2) {
            const comparedArguments = (comparison.streamArguments ??=
                compareArguments(ruleContext, fieldInfo1.streamArguments, fieldInfo2.streamArguments));
            if (sameArguments(ruleContext, comparedArguments, scope1, scope2)) {
                reason +=
                    '. See https://github.com/graphql/defer-stream-wg/discussions/100';
            }
        }
        return { responseName, reason, fields1: [node1], fields2: [node2] };
    }
    const type1 = def1?.type;
    const type2 = def2?.type;
    if (type1 && type2 && doTypesConflict(ruleContext, type1, type2)) {
        const type1String = (fieldInfo1.typeString ??= (0, inspect_ts_1.inspect)(type1));
        const type2String = (fieldInfo2.typeString ??= (0, inspect_ts_1.inspect)(type2));
        return {
            responseName,
            reason: `they return conflicting types "${type1String}" and "${type2String}"`,
            fields1: [node1],
            fields2: [node2],
        };
    }
    const selectionSet1 = node1.selectionSet;
    const selectionSet2 = node2.selectionSet;
    if (selectionSet1 && selectionSet2) {
        const conflicts = findConflictsBetweenSubSelectionSets(validationContext, ruleContext, areMutuallyExclusive, fieldInfo1.namedType, selectionSet1, scope1, fieldInfo2.namedType, selectionSet2, scope2);
        return subfieldConflicts(conflicts, responseName, node1, node2);
    }
}
function getFieldInfo(fieldDetails) {
    return (fieldDetails.info ??= {
        comparisons: new Map(),
        namedType: (0, definition_ts_1.getNamedType)(fieldDetails.definition?.type),
        arguments: getSortedArguments(fieldDetails.node.arguments),
        streamArguments: getSortedArguments(fieldDetails.streamDirective?.arguments),
    });
}
function getSortedArguments(args) {
    if (args === undefined || args.length === 0) {
        return;
    }
    return args.length === 1 ? args : args.slice().sort(compareByName);
}
function compareByName(first, second) {
    if (first.name.value === second.name.value) {
        return 0;
    }
    return first.name.value < second.name.value ? -1 : 1;
}
function compareArguments(ruleContext, args1, args2) {
    const valuesWithVariables = [];
    if (args1 === undefined) {
        return {
            sameStructure: args2 === undefined,
            valuesWithVariables,
        };
    }
    if (args1.length !== args2?.length) {
        return { sameStructure: false, valuesWithVariables };
    }
    for (let i = 0; i < args1.length; ++i) {
        spendComplexityBudget(ruleContext, 1);
        const arg1 = args1[i];
        const arg2 = args2[i];
        if (arg1.name.value !== arg2.name.value) {
            return { sameStructure: false, valuesWithVariables };
        }
        const valueInfo1 = getValueInfo(ruleContext, arg1.value);
        if (valueInfo1.comparisonKey !==
            getValueInfo(ruleContext, arg2.value).comparisonKey) {
            return { sameStructure: false, valuesWithVariables };
        }
        if (valueInfo1.variables.length !== 0) {
            valuesWithVariables.push(valueInfo1);
        }
    }
    return { sameStructure: true, valuesWithVariables };
}
function sameArguments(ruleContext, comparison, scope1, scope2) {
    if (!comparison.sameStructure) {
        return false;
    }
    return (scope1 === scope2 ||
        comparison.valuesWithVariables.every((value) => {
            spendComplexityBudget(ruleContext, 1);
            return (!usesLocalVariables(ruleContext, value, scope1) &&
                !usesLocalVariables(ruleContext, value, scope2));
        }));
}
function usesLocalVariables(ruleContext, value, scope) {
    if (scope === undefined) {
        return false;
    }
    const dependencies = (value.scopeDependencies ??= new Map());
    const cached = dependencies.get(scope.definition);
    if (cached !== undefined) {
        return cached;
    }
    const dependsOnScope = value.variables.some((variable) => {
        spendComplexityBudget(ruleContext, 1);
        return scope.variableDefinitions.has(variable);
    });
    dependencies.set(scope.definition, dependsOnScope);
    return dependsOnScope;
}
function getValueInfo(ruleContext, value) {
    const cached = ruleContext.valueInfoByNode.get(value);
    if (cached !== undefined) {
        return cached;
    }
    const variables = [];
    const comparisonKey = JSON.stringify(value, (_key, node) => {
        if (!(0, ast_ts_1.isNode)(node)) {
            return node;
        }
        switch (node.kind) {
            case kinds_ts_1.Kind.VARIABLE:
                variables.push(node.name.value);
                return [node.kind, node.name.value];
            case kinds_ts_1.Kind.OBJECT:
                return [node.kind, node.fields.slice().sort(compareByName)];
            case kinds_ts_1.Kind.OBJECT_FIELD:
                return [node.name.value, node.value];
            case kinds_ts_1.Kind.LIST:
                return [node.kind, node.values];
            case kinds_ts_1.Kind.STRING:
                return [node.kind, node.value, node.block === true];
            default:
                return [node.kind, 'value' in node ? node.value : null];
        }
    });
    const valueInfo = { comparisonKey, variables };
    ruleContext.valueInfoByNode.set(value, valueInfo);
    return valueInfo;
}
function doTypesConflict(ruleContext, type1, type2) {
    if (type1 === type2) {
        return false;
    }
    spendComplexityBudget(ruleContext, 1);
    if ((0, definition_ts_1.isListType)(type1)) {
        return (0, definition_ts_1.isListType)(type2)
            ? doTypesConflict(ruleContext, type1.ofType, type2.ofType)
            : true;
    }
    if ((0, definition_ts_1.isListType)(type2)) {
        return true;
    }
    if ((0, definition_ts_1.isNonNullType)(type1)) {
        return (0, definition_ts_1.isNonNullType)(type2)
            ? doTypesConflict(ruleContext, type1.ofType, type2.ofType)
            : true;
    }
    if ((0, definition_ts_1.isNonNullType)(type2)) {
        return true;
    }
    if ((0, definition_ts_1.isLeafType)(type1) || (0, definition_ts_1.isLeafType)(type2)) {
        return type1 !== type2;
    }
    return false;
}
function collectFields(validationContext, ruleContext, parentType, selectionSet) {
    const { cachedCollectFieldsResults } = ruleContext;
    let bySelectionSet = cachedCollectFieldsResults.get(parentType);
    if (!bySelectionSet) {
        bySelectionSet = new Map();
        cachedCollectFieldsResults.set(parentType, bySelectionSet);
    }
    let collectFieldsResult = bySelectionSet.get(selectionSet);
    if (!collectFieldsResult) {
        collectFieldsResult = {
            groupedFieldSet: new AccumulatorMap_ts_1.AccumulatorMap(),
            spreads: [],
            spreadsByName: new AccumulatorMap_ts_1.AccumulatorMap(),
        };
        collectFieldsImpl(validationContext, parentType, selectionSet, collectFieldsResult);
        bySelectionSet.set(selectionSet, collectFieldsResult);
    }
    return collectFieldsResult;
}
function collectFragmentSelections(validationContext, ruleContext, scopedFragment) {
    const fragment = scopedFragment.definition;
    const fragmentType = (0, typeFromAST_ts_1.typeFromAST)(validationContext.getSchema(), fragment.typeCondition);
    const fields = collectFields(validationContext, ruleContext, fragmentType, fragment.selectionSet);
    return getScopedSelections(ruleContext, fields, scopedFragment.variableDefinitions.size !== 0 ? scopedFragment : undefined);
}
function collectFieldsImpl(validationContext, parentType, selectionSet, result) {
    for (const selection of selectionSet.selections) {
        switch (selection.kind) {
            case kinds_ts_1.Kind.FIELD: {
                const fieldName = selection.name.value;
                const fieldDef = (0, definition_ts_1.isCompositeType)(parentType)
                    ? validationContext.getSchema().getField(parentType, fieldName)
                    : undefined;
                const responseName = selection.alias
                    ? selection.alias.value
                    : fieldName;
                const streamDirective = selection.directives?.find((directive) => directive.name.value === 'stream');
                result.groupedFieldSet.add(responseName, {
                    parentType,
                    node: selection,
                    definition: fieldDef,
                    isSimpleLeaf: (selection.arguments?.length ?? 0) === 0 &&
                        !selection.selectionSet &&
                        streamDirective === undefined,
                    streamDirective,
                });
                break;
            }
            case kinds_ts_1.Kind.FRAGMENT_SPREAD: {
                if ((selection.arguments?.length ?? 0) > 0 &&
                    (0, getFragmentGraph_ts_1.getFragmentGraph)(validationContext).closingSpreads.has(selection)) {
                    break;
                }
                const name = selection.name.value;
                const signature = validationContext.getFragmentSignatureByName()(name);
                if (signature) {
                    const spread = {
                        node: selection,
                        signature,
                        arguments: getSortedArguments(selection.arguments),
                    };
                    result.spreads.push(spread);
                    result.spreadsByName.add(name, spread);
                }
                break;
            }
            case kinds_ts_1.Kind.INLINE_FRAGMENT: {
                const typeCondition = selection.typeCondition;
                const inlineFragmentType = typeCondition
                    ? (0, typeFromAST_ts_1.typeFromAST)(validationContext.getSchema(), typeCondition)
                    : parentType;
                collectFieldsImpl(validationContext, inlineFragmentType, selection.selectionSet, result);
                break;
            }
        }
    }
}
function getScopedSelections(ruleContext, collectFieldsResult, scope) {
    const byScope = (collectFieldsResult.byScope ??= new Map());
    const cached = byScope.get(scope);
    if (cached) {
        return cached;
    }
    const distinctFragments = new Set();
    for (const spread of collectFieldsResult.spreads) {
        spendComplexityBudget(ruleContext, 1);
        distinctFragments.add(getScopedFragment(ruleContext, spread, scope));
    }
    const result = {
        scope,
        fields: collectFieldsResult.groupedFieldSet,
        scopedFragments: Array.from(distinctFragments),
        spreadsByName: collectFieldsResult.spreadsByName,
    };
    byScope.set(scope, result);
    return result;
}
function getScopedFragment(ruleContext, spread, scope) {
    if (spread.signature.variableDefinitions.size === 0) {
        return spread.signature;
    }
    let fragmentSpreadInfo = spread.info;
    if (fragmentSpreadInfo === undefined) {
        const parts = [];
        const values = [];
        if (spread.arguments !== undefined) {
            for (const { name, value } of spread.arguments) {
                const argument = getValueInfo(ruleContext, value);
                parts.push(name.value, argument.comparisonKey);
                if (argument.variables.length !== 0) {
                    values.push(argument);
                }
            }
        }
        const fragmentSpreadInfoKey = JSON.stringify([
            spread.node.name.value,
            parts,
        ]);
        fragmentSpreadInfo = ruleContext.fragmentSpreadInfoByKey.get(fragmentSpreadInfoKey);
        if (fragmentSpreadInfo === undefined) {
            fragmentSpreadInfo = {
                values,
                byScope: new Map(),
            };
            ruleContext.fragmentSpreadInfoByKey.set(fragmentSpreadInfoKey, fragmentSpreadInfo);
        }
        spread.info = fragmentSpreadInfo;
    }
    const variableScope = fragmentSpreadInfo.values.some((value) => {
        spendComplexityBudget(ruleContext, 1);
        return usesLocalVariables(ruleContext, value, scope);
    })
        ? scope
        : undefined;
    let fragmentScope = fragmentSpreadInfo.byScope.get(variableScope);
    if (fragmentScope === undefined) {
        fragmentScope = { ...spread.signature };
        fragmentSpreadInfo.byScope.set(variableScope, fragmentScope);
    }
    return fragmentScope;
}
function getFragmentSpreadDescription(ruleContext, node) {
    const description = {
        ...node,
        name: { ...node.name, value: maybeAbbreviate(node.name.value) },
        directives: [],
    };
    let size = 1;
    for (const argument of node.arguments ?? []) {
        size +=
            2 +
                argument.name.value.length +
                getValueInfo(ruleContext, argument.value).comparisonKey.length;
        if (size > MAX_FRAGMENT_ARGUMENT_SIZE) {
            return description.name.value + '(...)';
        }
    }
    return (0, printer_ts_1.print)(description).slice(3);
}
function subfieldConflicts(conflicts, responseName, node1, node2) {
    if (conflicts.length > 0) {
        let message = '';
        for (const { responseName: name, reason } of conflicts) {
            message +=
                (message === '' ? '' : ' and ') +
                    `subfields "${maybeAbbreviate(name)}" conflict because ${reason}`;
            if (message.length > MAX_CONFLICT_DETAIL_LENGTH) {
                break;
            }
        }
        return {
            responseName,
            reason: maybeAbbreviate(message),
            fields1: collectConflictNodes(node1, conflicts, 'fields1'),
            fields2: collectConflictNodes(node2, conflicts, 'fields2'),
        };
    }
}
function collectConflictNodes(node, conflicts, side) {
    const nodes = [node];
    for (const conflict of conflicts) {
        const remaining = MAX_CONFLICT_NODES - nodes.length;
        const retainedNodes = conflict[side].slice(-remaining);
        nodes.push(...retainedNodes);
        if (nodes.length === MAX_CONFLICT_NODES) {
            break;
        }
    }
    return nodes;
}
function maybeAbbreviate(text) {
    return text.length > MAX_CONFLICT_DETAIL_LENGTH
        ? text.slice(0, MAX_CONFLICT_DETAIL_LENGTH) + '...'
        : text;
}
function spendComplexityBudget(ruleContext, cost) {
    ruleContext.remainingComplexityBudget -= cost;
    if (ruleContext.remainingComplexityBudget < 0) {
        throw validationAbortedError_ts_1.validationAbortedError;
    }
}
class OrderedPairSet {
    constructor() {
        this._data = new Map();
    }
    has(a, b, weaklyPresent) {
        const result = this._data.get(a)?.get(b);
        if (result === undefined) {
            return false;
        }
        return weaklyPresent ? true : weaklyPresent === result;
    }
    add(a, b, weaklyPresent) {
        const map = this._data.get(a);
        if (map === undefined) {
            this._data.set(a, new Map([[b, weaklyPresent]]));
        }
        else {
            map.set(b, weaklyPresent);
        }
    }
}
class PairSet {
    constructor() {
        this._orderedPairSet = new OrderedPairSet();
    }
    has(a, b, weaklyPresent = false) {
        return (this._orderedPairSet.has(a, b, weaklyPresent) ||
            this._orderedPairSet.has(b, a, weaklyPresent));
    }
    add(a, b, weaklyPresent = false) {
        this._orderedPairSet.add(a, b, weaklyPresent);
    }
}
//# sourceMappingURL=OverlappingFieldsCanBeMergedRule.js.map