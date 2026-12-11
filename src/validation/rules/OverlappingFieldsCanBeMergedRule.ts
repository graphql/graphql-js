/** @category Validation Rules */

import { AccumulatorMap } from '../../jsutils/AccumulatorMap.ts';
import { inspect } from '../../jsutils/inspect.ts';
import type { Maybe } from '../../jsutils/Maybe.ts';
import { memoize1 } from '../../jsutils/memoize1.ts';
import { memoize3 } from '../../jsutils/memoize3.ts';

import { GraphQLError } from '../../error/GraphQLError.ts';

import type {
  ArgumentNode,
  DirectiveNode,
  FieldNode,
  FragmentArgumentNode,
  FragmentDefinitionNode,
  FragmentSpreadNode,
  NameNode,
  SelectionSetNode,
  ValueNode,
} from '../../language/ast.ts';
import { isNode } from '../../language/ast.ts';
import { Kind } from '../../language/kinds.ts';
import { print } from '../../language/printer.ts';
import type { ASTVisitor } from '../../language/visitor.ts';

import type {
  GraphQLField,
  GraphQLNamedType,
  GraphQLOutputType,
} from '../../type/definition.ts';
import {
  getNamedType,
  isCompositeType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
} from '../../type/definition.ts';

import { typeFromAST } from '../../utilities/typeFromAST.ts';
import type { FragmentSignature } from '../../utilities/TypeInfo.ts';

import { getFragmentGraph } from '../getFragmentGraph.ts';
import { validationAbortedError } from '../validationAbortedError.ts';
import type { ValidationContext } from '../ValidationContext.ts';

/* eslint-disable max-params */
// This file contains a lot of such errors but we plan to refactor it anyway
// so just disable it for entire file.

// Keep diagnostic detail bounded independently of document size.
const MAX_CONFLICT_DETAIL_LENGTH = 1000;
const MAX_CONFLICT_NODES = 20;
const MAX_FRAGMENT_ARGUMENT_SIZE = 256;

// Meter work that can grow through repeated comparisons and fragment scopes.
// Collecting a selection set's fields is shared across scopes and is not charged.
const MAX_COMPLEXITY_BUDGET = 500_000;

/**
 * Overlapping fields can be merged
 *
 * A selection set is only valid if all fields (including spreading any
 * fragments) either correspond to distinct response names or can be merged
 * without ambiguity.
 *
 * See https://spec.graphql.org/draft/#sec-Field-Selection-Merging
 * @param validationContext - The validation context used while checking the document.
 * @returns A visitor that reports validation errors for this rule.
 * @example
 * ```ts
 * import { buildSchema, parse, validate } from 'graphql';
 * import { OverlappingFieldsCanBeMergedRule } from 'graphql/validation';
 *
 * const schema = buildSchema(`
 *   type Query {
 *     dog: Dog
 *   }
 *
 *   type Dog {
 *     name: String
 *     barkVolume: Int
 *   }
 * `);
 *
 * const invalidDocument = parse(`
 *   { dog { value: barkVolume value: name } }
 * `);
 * const invalidErrors = validate(schema, invalidDocument, [
 *   OverlappingFieldsCanBeMergedRule,
 * ]);
 *
 * invalidErrors.length; // => 1
 *
 * const validDocument = parse(`
 *   { dog { barkVolume name } }
 * `);
 * const validErrors = validate(schema, validDocument, [
 *   OverlappingFieldsCanBeMergedRule,
 * ]); // => []
 * ```
 */
export function OverlappingFieldsCanBeMergedRule(
  validationContext: ValidationContext,
): ASTVisitor {
  const ruleContext: RuleContext = {
    // Record which selection sets have been compared with which fragments in
    // their respective scopes.
    comparedSelectionsAndFragmentPairs: new OrderedPairSet(),
    // Record pairs of scoped fragments already compared, in either order.
    comparedFragmentPairs: new PairSet(),

    // Reuse the fields and spreads collected for a selection set under a given
    // parent type. The parent type determines the field definitions.
    cachedCollectFieldsResults: new Map(),
    // Reuse each value node's structural comparison key and the names of the
    // variables it references across argument comparisons.
    valueInfoByNode: new Map(),
    // For spreads of the same fragment, reuse the variable references and
    // scope cache when all supplied arguments match.
    fragmentSpreadInfoByKey: new Map(),
    // Check each group once, even when several groups overlap it.
    hasOnlyCompatibleSimpleFields: memoize1(
      (fields: ReadonlyArray<FieldDetails>) =>
        fields.every((field) =>
          areCompatibleSimpleFields(ruleContext, fields[0], field),
        ),
    ),
    remainingComplexityBudget: MAX_COMPLEXITY_BUDGET,
  };
  let fragmentScope: VariableScope | undefined;

  return {
    FragmentDefinition: {
      enter(node) {
        const fragmentName = node.name.value;
        const fragmentSignature =
          validationContext.getFragmentSignatureByName()(fragmentName);
        fragmentScope = getVariableScope(fragmentSignature);
      },
      leave() {
        fragmentScope = undefined;
      },
    },
    SelectionSet(selectionSet, _key, parent) {
      // Inline fragments are flattened into their enclosing response level.
      // Their fields' own selection sets are still visited independently.
      if (parent && 'kind' in parent && parent.kind === Kind.INLINE_FRAGMENT) {
        return;
      }
      if (
        selectionSet.selections.length <= 1 &&
        selectionSet.selections[0]?.kind !== Kind.INLINE_FRAGMENT
      ) {
        return;
      }
      const conflicts = findConflictsWithinSelectionSet(
        validationContext,
        ruleContext,
        validationContext.getParentType(),
        selectionSet,
        fragmentScope,
      );
      for (const { responseName, reason, fields1, fields2 } of conflicts) {
        validationContext.reportError(
          new GraphQLError(
            `Fields "${maybeAbbreviate(responseName)}" conflict because ${reason}. Use different aliases on the fields to fetch both if this was intentional.`,
            { nodes: fields1.concat(fields2) },
          ),
        );
      }
    },
  };
}

interface Conflict {
  responseName: string;
  reason: string;
  fields1: Array<FieldNode>;
  fields2: Array<FieldNode>;
}
// A field node and its definition in the parent-type context.
interface FieldDetails {
  parentType: Maybe<GraphQLNamedType>;
  node: FieldNode;
  definition: Maybe<GraphQLField<unknown, unknown>>;
  info?: FieldInfo;
  isSimpleLeaf: boolean;
  streamDirective: DirectiveNode | undefined;
}
interface FieldInfo {
  comparisons: Map<FieldInfo, FieldComparison>;
  namedType: Maybe<GraphQLNamedType>;
  arguments: ArgumentNodes | undefined;
  streamArguments: ArgumentNodes | undefined;
  typeString?: string;
}
interface FieldComparison {
  sameName?: boolean;
  arguments?: ArgumentComparison;
  streamArguments?: ArgumentComparison;
}
interface ArgumentComparison {
  sameStructure: boolean;
  valuesWithVariables: ReadonlyArray<ValueInfo>;
}
interface SelectionGroups<T> extends AccumulatorMap<string, T> {
  overlaps?: Map<SelectionGroups<T>, Array<OverlappingGroup<T>>>;
}
interface OverlappingGroup<T> {
  name: string;
  first: ReadonlyArray<T>;
  second: ReadonlyArray<T>;
}
// Equivalent spreads share a scope. The signature identifies declarations;
// object identity distinguishes scopes with different fragment arguments.
type VariableScope = FragmentSignature;
// One written call, with the same argument representation used for a field.
interface FragmentSpread {
  node: FragmentSpreadNode;
  signature: FragmentSignature;
  arguments: ArgumentNodes | undefined;
  info?: FragmentSpreadInfo;
}
interface ScopedSelections {
  scope: VariableScope | undefined;
  fields: SelectionGroups<FieldDetails>;
  scopedFragments: ReadonlyArray<VariableScope>;
  spreadsByName: SelectionGroups<FragmentSpread>;
}

interface CollectFieldsResult {
  groupedFieldSet: SelectionGroups<FieldDetails>;
  spreads: Array<FragmentSpread>;
  spreadsByName: SelectionGroups<FragmentSpread>;
  byScope?: Map<VariableScope | undefined, ScopedSelections>;
}
type ArgumentNodes = ReadonlyArray<ArgumentNode | FragmentArgumentNode>;
interface FragmentSpreadInfo {
  values: ReadonlyArray<ValueInfo>;
  // Cache the resulting fragment scope by the arguments' enclosing scope.
  // An undefined key means no local references; an undefined value means
  // the target fragment declares no variables.
  byScope: Map<VariableScope | undefined, VariableScope | undefined>;
}
interface RuleContext {
  reportedSpreadPairs?: PairSet<FragmentSpreadNode>;
  comparedSelectionsAndFragmentPairs: OrderedPairSet<
    ScopedSelections,
    VariableScope
  >;
  comparedFragmentPairs: PairSet<VariableScope>;
  cachedCollectFieldsResults: Map<
    Maybe<GraphQLNamedType>,
    Map<SelectionSetNode, CollectFieldsResult>
  >;
  valueInfoByNode: Map<ValueNode, ValueInfo>;
  fragmentSpreadInfoByKey: Map<string, FragmentSpreadInfo>;
  hasOnlyCompatibleSimpleFields: (
    fields: ReadonlyArray<FieldDetails>,
  ) => boolean;
  remainingComplexityBudget: number;
}

/**
 * This rule's `collectFields` groups fields by response name, including
 * fields from inline fragments. The executor's `collectFields` expands
 * named fragments too. Here we record their spreads separately so we can
 * check each fragment for internal conflicts just once.
 *
 * Within one selection set, there are three kinds of pairs to compare.
 *
 * - Two collected fields (`collectConflictsWithin`).
 * - A collected field and a named fragment
 *   (`collectConflictsBetweenSelectionsAndFragment`).
 * - Two named fragments (`collectConflictsBetweenFragments`).
 *
 * Each spread's arguments determine the fragment's variable scope.
 * We also compare the arguments of spreads of the same fragment where
 * they occur so we can report each conflicting pair.
 *
 * If two fields with the same response name both have selection sets,
 * `findConflict` calls `findConflictsBetweenSubSelectionSets`.
 *
 * @internal
 */
function findConflictsWithinSelectionSet(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  parentType: Maybe<GraphQLNamedType>,
  selectionSet: SelectionSetNode,
  scope: VariableScope | undefined,
): Array<Conflict> {
  const conflicts: Array<Conflict> = [];

  const collectFieldsResult = collectFields(
    validationContext,
    ruleContext,
    parentType,
    selectionSet,
  );

  collectConflictsWithin(
    validationContext,
    ruleContext,
    conflicts,
    collectFieldsResult,
    scope,
  );

  // Prepare fragment uses only for comparisons with fields or another spread.
  if (
    collectFieldsResult.spreads.length !== 0 &&
    (collectFieldsResult.groupedFieldSet.size !== 0 ||
      collectFieldsResult.spreads.length > 1)
  ) {
    const selections = getScopedSelections(
      ruleContext,
      collectFieldsResult,
      scope,
    );
    forEachPairWithin(
      selections.spreadsByName,
      (_name, first, second) =>
        collectSpreadConflict(
          validationContext,
          ruleContext,
          first,
          scope,
          second,
          scope,
        ),
      hasOnlySimpleSpreads,
    );
    const { scopedFragments } = selections;
    for (let i = 0; i < scopedFragments.length; i++) {
      collectConflictsBetweenSelectionsAndFragment(
        validationContext,
        ruleContext,
        conflicts,
        false,
        selections,
        scopedFragments[i],
      );
      // Each pair of fragments only needs to be compared once.
      for (let j = i + 1; j < scopedFragments.length; j++) {
        collectConflictsBetweenFragments(
          validationContext,
          ruleContext,
          conflicts,
          false,
          scopedFragments[i],
          scopedFragments[j],
        );
      }
    }
  }
  return conflicts;
}

// Compare the original selections with those collected from this fragment.
// As we follow nested spreads, keep the original selections fixed.
function collectConflictsBetweenSelectionsAndFragment(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  conflicts: Array<Conflict>,
  areMutuallyExclusive: boolean,
  selections: ScopedSelections,
  fragment: VariableScope,
): void {
  // There can be more pairs of selection sets and fragments than document nodes.
  // Count attempts even when an empty collection or the pair cache skips them.
  spendComplexityBudget(ruleContext, 1);

  if (
    selections.fields.size === 0 &&
    (areMutuallyExclusive || selections.spreadsByName.size === 0)
  ) {
    return;
  }

  const comparedPairs = ruleContext.comparedSelectionsAndFragmentPairs;
  if (comparedPairs.has(selections, fragment, areMutuallyExclusive)) {
    return;
  }
  comparedPairs.add(selections, fragment, areMutuallyExclusive);

  const fragmentSelections = collectFragmentSelections(
    validationContext,
    ruleContext,
    fragment,
  );

  // Do not compare a selection set to itself in the same variable scope.
  if (selections === fragmentSelections) {
    return;
  }

  collectConflictsBetween(
    validationContext,
    ruleContext,
    conflicts,
    areMutuallyExclusive,
    selections,
    fragmentSelections,
  );

  for (const referencedFragment of fragmentSelections.scopedFragments) {
    collectConflictsBetweenSelectionsAndFragment(
      validationContext,
      ruleContext,
      conflicts,
      areMutuallyExclusive,
      selections,
      referencedFragment,
    );
  }
}

// Compare the selections collected from two fragments, then follow any nested
// spreads in either fragment.
function collectConflictsBetweenFragments(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  conflicts: Array<Conflict>,
  areMutuallyExclusive: boolean,
  firstFragment: VariableScope,
  secondFragment: VariableScope,
): void {
  // Count attempted fragment pairs, including identity and cache hits.
  spendComplexityBudget(ruleContext, 2);

  // We already compared the arguments where these spreads occur.
  if (firstFragment.definition === secondFragment.definition) {
    return;
  }
  const { comparedFragmentPairs } = ruleContext;
  // Memoize so two fragments are not compared for conflicts more than once.
  if (
    comparedFragmentPairs.has(
      firstFragment,
      secondFragment,
      areMutuallyExclusive,
    )
  ) {
    return;
  }
  comparedFragmentPairs.add(
    firstFragment,
    secondFragment,
    areMutuallyExclusive,
  );

  const selections1 = collectFragmentSelections(
    validationContext,
    ruleContext,
    firstFragment,
  );
  const selections2 = collectFragmentSelections(
    validationContext,
    ruleContext,
    secondFragment,
  );

  collectConflictsBetween(
    validationContext,
    ruleContext,
    conflicts,
    areMutuallyExclusive,
    selections1,
    selections2,
  );

  // Follow spreads on both sides, keeping the other fragment fixed.
  for (const referencedFragment2 of selections2.scopedFragments) {
    collectConflictsBetweenFragments(
      validationContext,
      ruleContext,
      conflicts,
      areMutuallyExclusive,
      firstFragment,
      referencedFragment2,
    );
  }

  for (const referencedFragment1 of selections1.scopedFragments) {
    collectConflictsBetweenFragments(
      validationContext,
      ruleContext,
      conflicts,
      areMutuallyExclusive,
      referencedFragment1,
      secondFragment,
    );
  }
}

// The visitor checks for conflicts within each selection set.
//
//   user { name ...A }  # Compare name with fields in A.
//   user { name ...B }  # Compare name with fields in B.
//
// To merge the two selections of user, this function checks for conflicts
// between the sets. Each comparison takes one side from each set.
//
//   First set     Second set
//   name          name
//   name          fields in B
//   fields in A   name
//   fields in A   fields in B
function findConflictsBetweenSubSelectionSets(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  areMutuallyExclusive: boolean,
  parentType1: Maybe<GraphQLNamedType>,
  selectionSet1: SelectionSetNode,
  scope1: VariableScope | undefined,
  parentType2: Maybe<GraphQLNamedType>,
  selectionSet2: SelectionSetNode,
  scope2: VariableScope | undefined,
): Array<Conflict> {
  const conflicts: Array<Conflict> = [];

  const collectFieldsResult1 = collectFields(
    validationContext,
    ruleContext,
    parentType1,
    selectionSet1,
  );
  const selections1 = getScopedSelections(
    ruleContext,
    collectFieldsResult1,
    scope1,
  );
  const collectFieldsResult2 = collectFields(
    validationContext,
    ruleContext,
    parentType2,
    selectionSet2,
  );
  const selections2 = getScopedSelections(
    ruleContext,
    collectFieldsResult2,
    scope2,
  );

  // Compare the selections collected from the two sets.
  collectConflictsBetween(
    validationContext,
    ruleContext,
    conflicts,
    areMutuallyExclusive,
    selections1,
    selections2,
  );

  // Compare the first set's selections with the second set's named fragments.
  for (const fragment2 of selections2.scopedFragments) {
    collectConflictsBetweenSelectionsAndFragment(
      validationContext,
      ruleContext,
      conflicts,
      areMutuallyExclusive,
      selections1,
      fragment2,
    );
  }

  // Compare the second set's selections with the first set's named fragments.
  for (const fragment1 of selections1.scopedFragments) {
    collectConflictsBetweenSelectionsAndFragment(
      validationContext,
      ruleContext,
      conflicts,
      areMutuallyExclusive,
      selections2,
      fragment1,
    );
  }

  // Compare the named fragments from one set with those from the other.
  for (const fragment1 of selections1.scopedFragments) {
    for (const fragment2 of selections2.scopedFragments) {
      collectConflictsBetweenFragments(
        validationContext,
        ruleContext,
        conflicts,
        areMutuallyExclusive,
        fragment1,
        fragment2,
      );
    }
  }
  return conflicts;
}

// Compare each pair of fields with the same response name once.
function collectConflictsWithin(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  conflicts: Array<Conflict>,
  collectFieldsResult: CollectFieldsResult,
  scope: VariableScope | undefined,
): void {
  forEachPairWithin(
    collectFieldsResult.groupedFieldSet,
    (responseName, field1, field2) => {
      const conflict = findConflict(
        validationContext,
        ruleContext,
        false,
        responseName,
        field1,
        scope,
        field2,
        scope,
      );
      if (conflict) {
        conflicts.push(conflict);
      }
    },
    ruleContext.hasOnlyCompatibleSimpleFields,
  );
}

function forEachPairWithin<T>(
  groups: ReadonlyMap<string, ReadonlyArray<T>>,
  visit: (name: string, first: T, second: T) => void,
  canSkipGroup: (group: ReadonlyArray<T>) => boolean,
): void {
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

// For each response name present in both collections, compare each field
// in the first collection with every matching field in the second.
// Also compare spreads of the same fragment unless the parent fields
// are mutually exclusive.
function collectConflictsBetween(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  conflicts: Array<Conflict>,
  parentFieldsAreMutuallyExclusive: boolean,
  first: ScopedSelections,
  second: ScopedSelections,
): void {
  forEachPairBetween(
    ruleContext,
    first.fields,
    second.fields,
    (responseName, field1, field2) => {
      const conflict = findConflict(
        validationContext,
        ruleContext,
        parentFieldsAreMutuallyExclusive,
        responseName,
        field1,
        first.scope,
        field2,
        second.scope,
      );
      if (conflict) {
        conflicts.push(conflict);
      }
    },
    (left, right) =>
      areCompatibleSimpleFields(ruleContext, left[0], right[0]) &&
      (left.length === 1 || ruleContext.hasOnlyCompatibleSimpleFields(left)) &&
      (right.length === 1 || ruleContext.hasOnlyCompatibleSimpleFields(right)),
  );

  if (!parentFieldsAreMutuallyExclusive) {
    forEachPairBetween(
      ruleContext,
      first.spreadsByName,
      second.spreadsByName,
      (_name, spread1, spread2) =>
        collectSpreadConflict(
          validationContext,
          ruleContext,
          spread1,
          first.scope,
          spread2,
          second.scope,
        ),
      (left, right) =>
        hasOnlySimpleSpreads(left) && hasOnlySimpleSpreads(right),
    );
  }
}

function forEachPairBetween<T>(
  ruleContext: RuleContext,
  first: SelectionGroups<T>,
  second: SelectionGroups<T>,
  visit: (name: string, first: T, second: T) => void,
  canSkipGroups: (left: ReadonlyArray<T>, right: ReadonlyArray<T>) => boolean,
): void {
  if (first.size === 0 || second.size === 0) {
    return;
  }
  const overlaps = getOverlappingGroups(ruleContext, first, second);
  for (const group of overlaps) {
    if (canSkipGroups(group.first, group.second)) {
      // The same overlap can be visited in multiple scopes.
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

// The groups belong to this validation. Cache their matching names here
// so different scopes can reuse them while comparing their own arguments.
function getOverlappingGroups<T>(
  ruleContext: RuleContext,
  first: SelectionGroups<T>,
  second: SelectionGroups<T>,
): Array<OverlappingGroup<T>> {
  const cache = (first.overlaps ??= new Map());
  const cached = cache.get(second);
  if (cached !== undefined) {
    return cached;
  }

  const overlaps: Array<OverlappingGroup<T>> = [];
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

function isSimpleSpread(spread: FragmentSpread): boolean {
  return spread.arguments === undefined;
}

// Spreads that all omit arguments cannot disagree on them.
const hasOnlySimpleSpreads = memoize1((group: ReadonlyArray<FragmentSpread>) =>
  group.every(isSimpleSpread),
);

function collectSpreadConflict(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  first: FragmentSpread,
  firstScope: VariableScope | undefined,
  second: FragmentSpread,
  secondScope: VariableScope | undefined,
): void {
  spendComplexityBudget(ruleContext, 1);
  const comparison = compareSpreadArguments(ruleContext, first, second);
  if (!sameArguments(ruleContext, comparison, firstScope, secondScope)) {
    const reason = comparison.sameStructure
      ? 'reference variables from different scopes'
      : 'have different fragment arguments';
    reportSpreadConflict(
      validationContext,
      ruleContext,
      first.node,
      second.node,
      reason,
    );
  }
}

// Reuse the structural comparison when the same two spread calls are visited
// in the same order under different caller scopes.
const compareSpreadArguments = memoize3(
  (ruleContext: RuleContext, first: FragmentSpread, second: FragmentSpread) =>
    compareArguments(ruleContext, first.arguments, second.arguments),
);

function reportSpreadConflict(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  node1: FragmentSpreadNode,
  node2: FragmentSpreadNode,
  reason: string,
): void {
  // Different caller scopes can lead to the same two written spreads.
  const reported = (ruleContext.reportedSpreadPairs ??= new PairSet());
  if (reported.has(node1, node2)) {
    return;
  }
  reported.add(node1, node2);

  validationContext.reportError(
    new GraphQLError(
      `Spreads "${maybeAbbreviate(node1.name.value)}" conflict because ${getFragmentSpreadDescription(ruleContext, node1)} and ${getFragmentSpreadDescription(ruleContext, node2)} ${reason}.`,
      { nodes: [node1, node2] },
    ),
  );
}

function areCompatibleSimpleFields(
  ruleContext: RuleContext,
  first: FieldDetails,
  second: FieldDetails,
): boolean {
  if (
    !first.isSimpleLeaf ||
    !second.isSimpleLeaf ||
    first.node.name.value !== second.node.name.value
  ) {
    return false;
  }
  const type1 = first.definition?.type;
  const type2 = second.definition?.type;
  return type1 === undefined || type2 === undefined
    ? type1 === type2
    : !doTypesConflict(ruleContext, type1, type2);
}

// Determines if there is a conflict between two particular fields, including
// comparing their sub-fields.
function findConflict(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  parentFieldsAreMutuallyExclusive: boolean,
  responseName: string,
  fieldDetails1: FieldDetails,
  scope1: VariableScope | undefined,
  fieldDetails2: FieldDetails,
  scope2: VariableScope | undefined,
): Maybe<Conflict> {
  const {
    parentType: parentType1,
    node: node1,
    definition: def1,
    streamDirective: streamDirective1,
  } = fieldDetails1;
  const {
    parentType: parentType2,
    node: node2,
    definition: def2,
    streamDirective: streamDirective2,
  } = fieldDetails2;

  // If it is known that two fields could not possibly apply at the same
  // time, due to the parent types, then it is safe to permit them to diverge
  // in aliased field or arguments used as they will not present any ambiguity
  // by differing.
  // It is known that two parent types could never overlap if they are
  // different Object types. Interface or Union types might overlap - if not
  // in the current state of the schema, then perhaps in some future version,
  // thus may not safely diverge.
  const areMutuallyExclusive =
    parentFieldsAreMutuallyExclusive ||
    (parentType1 !== parentType2 &&
      isObjectType(parentType1) &&
      isObjectType(parentType2));

  // Count attempted field pairs, including pairs skipped by type exclusivity.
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
    // Two aliases must refer to the same field.
    const name1 = node1.name.value;
    const name2 = node2.name.value;
    // Field names do not depend on the fragment scope.
    const sameName = (comparison.sameName ??= name1 === name2);
    if (!sameName) {
      return {
        responseName,
        reason: `"${maybeAbbreviate(name1)}" and "${maybeAbbreviate(name2)}" are different fields`,
        fields1: [node1],
        fields2: [node2],
      };
    }

    // Two field calls must have the same arguments.
    const comparedArguments = (comparison.arguments ??= compareArguments(
      ruleContext,
      fieldInfo1.arguments,
      fieldInfo2.arguments,
    ));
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
        compareArguments(
          ruleContext,
          fieldInfo1.streamArguments,
          fieldInfo2.streamArguments,
        ));
      if (sameArguments(ruleContext, comparedArguments, scope1, scope2)) {
        // This was allowed in previous alpha versions of `graphql-js`.
        reason +=
          '. See https://github.com/graphql/defer-stream-wg/discussions/100';
      }
    }
    return { responseName, reason, fields1: [node1], fields2: [node2] };
  }

  // The return type for each field.
  const type1 = def1?.type;
  const type2 = def2?.type;

  if (type1 && type2 && doTypesConflict(ruleContext, type1, type2)) {
    const type1String = (fieldInfo1.typeString ??= inspect(type1));
    const type2String = (fieldInfo2.typeString ??= inspect(type2));
    return {
      responseName,
      reason: `they return conflicting types "${type1String}" and "${type2String}"`,
      fields1: [node1],
      fields2: [node2],
    };
  }

  // Collect and compare sub-fields. If the parent fields are mutually
  // exclusive, then their sub-fields are also mutually exclusive.
  const selectionSet1 = node1.selectionSet;
  const selectionSet2 = node2.selectionSet;
  if (selectionSet1 && selectionSet2) {
    const conflicts = findConflictsBetweenSubSelectionSets(
      validationContext,
      ruleContext,
      areMutuallyExclusive,
      fieldInfo1.namedType,
      selectionSet1,
      scope1,
      fieldInfo2.namedType,
      selectionSet2,
      scope2,
    );
    return subfieldConflicts(conflicts, responseName, node1, node2);
  }
}

// Prepare field and directive arguments only when a field overlaps.
function getFieldInfo(fieldDetails: FieldDetails): FieldInfo {
  return (fieldDetails.info ??= {
    comparisons: new Map(),
    namedType: getNamedType(fieldDetails.definition?.type),
    arguments: getSortedArguments(fieldDetails.node.arguments),
    streamArguments: getSortedArguments(
      fieldDetails.streamDirective?.arguments,
    ),
  });
}

// Keep repeated arguments in source order so each occurrence is compared.
function getSortedArguments(
  args: ArgumentNodes | undefined,
): ArgumentNodes | undefined {
  if (args === undefined || args.length === 0) {
    return;
  }
  return args.length === 1 ? args : args.slice().sort(compareByName);
}

function compareByName(
  first: { readonly name: NameNode },
  second: { readonly name: NameNode },
): number {
  if (first.name.value === second.name.value) {
    return 0;
  }
  return first.name.value < second.name.value ? -1 : 1;
}

// Compare argument names and source values. Retain only values
// containing variables, whose meaning can differ between fragment scopes.
function compareArguments(
  ruleContext: RuleContext,
  args1: ArgumentNodes | undefined,
  args2: ArgumentNodes | undefined,
): ArgumentComparison {
  const valuesWithVariables: Array<ValueInfo> = [];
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
    // A prepared argument list can participate in many selection-pair comparisons.
    spendComplexityBudget(ruleContext, 1);
    const arg1 = args1[i];
    const arg2 = args2[i];
    if (arg1.name.value !== arg2.name.value) {
      return { sameStructure: false, valuesWithVariables };
    }
    const valueInfo1 = getValueInfo(ruleContext, arg1.value);
    if (
      valueInfo1.comparisonKey !==
      getValueInfo(ruleContext, arg2.value).comparisonKey
    ) {
      return { sameStructure: false, valuesWithVariables };
    }
    if (valueInfo1.variables.length !== 0) {
      valuesWithVariables.push(valueInfo1);
    }
  }
  return { sameStructure: true, valuesWithVariables };
}

function sameArguments(
  ruleContext: RuleContext,
  comparison: ArgumentComparison,
  scope1: VariableScope | undefined,
  scope2: VariableScope | undefined,
): boolean {
  if (!comparison.sameStructure) {
    return false;
  }
  // Equal expressions refer to the same variables within a scope. Across scopes,
  // they agree only when every reference is an operation variable.
  return (
    scope1 === scope2 ||
    comparison.valuesWithVariables.every((value) => {
      // Different scope pairs can revisit the same prepared values.
      spendComplexityBudget(ruleContext, 1);
      return (
        !usesLocalVariables(ruleContext, value, scope1) &&
        !usesLocalVariables(ruleContext, value, scope2)
      );
    })
  );
}

interface ValueInfo {
  comparisonKey: string;
  variables: ReadonlyArray<string>;
  scopeDependencies?: Map<FragmentDefinitionNode, boolean>;
}

function usesLocalVariables(
  ruleContext: RuleContext,
  value: ValueInfo,
  scope: VariableScope | undefined,
): boolean {
  if (scope === undefined) {
    return false;
  }
  // Declaration membership does not depend on the fragment arguments.
  const dependencies = (value.scopeDependencies ??= new Map());
  const cached = dependencies.get(scope.definition);
  if (cached !== undefined) {
    return cached;
  }
  const dependsOnScope = value.variables.some((variable) => {
    // A source value can be checked in several declaration contexts.
    spendComplexityBudget(ruleContext, 1);
    return scope.variableDefinitions.has(variable);
  });
  dependencies.set(scope.definition, dependsOnScope);
  return dependsOnScope;
}

// Keep variable names in the representation and compare their scopes separately.
function getValueInfo(ruleContext: RuleContext, value: ValueNode): ValueInfo {
  const cached = ruleContext.valueInfoByNode.get(value);
  if (cached !== undefined) {
    return cached;
  }
  const variables: Array<string> = [];
  const comparisonKey = JSON.stringify(value, (_key, node: unknown) => {
    if (!isNode(node)) {
      return node;
    }
    switch (node.kind) {
      case Kind.VARIABLE:
        variables.push(node.name.value);
        return [node.kind, node.name.value];
      case Kind.OBJECT:
        return [node.kind, node.fields.slice().sort(compareByName)];
      case Kind.OBJECT_FIELD:
        return [node.name.value, node.value];
      case Kind.LIST:
        return [node.kind, node.values];
      case Kind.STRING:
        return [node.kind, node.value, node.block === true];
      default:
        return [node.kind, 'value' in node ? node.value : null];
    }
  });
  const valueInfo = { comparisonKey, variables };
  ruleContext.valueInfoByNode.set(value, valueInfo);
  return valueInfo;
}

// Two types conflict if both types could not apply to a value simultaneously.
// Composite types are ignored as their individual field types will be compared
// later recursively. However List and Non-Null types must match.
function doTypesConflict(
  ruleContext: RuleContext,
  type1: GraphQLOutputType,
  type2: GraphQLOutputType,
): boolean {
  if (type1 === type2) {
    return false;
  }
  spendComplexityBudget(ruleContext, 1);
  if (isListType(type1)) {
    return isListType(type2)
      ? doTypesConflict(ruleContext, type1.ofType, type2.ofType)
      : true;
  }
  if (isListType(type2)) {
    return true;
  }
  if (isNonNullType(type1)) {
    return isNonNullType(type2)
      ? doTypesConflict(ruleContext, type1.ofType, type2.ofType)
      : true;
  }
  if (isNonNullType(type2)) {
    return true;
  }
  if (isLeafType(type1) || isLeafType(type2)) {
    return type1 !== type2;
  }
  return false;
}

// Given a selection set, return the collection of fields (a mapping of response
// name to field nodes and definitions) as well as a list of fragment spreads
// referenced via fragment spreads.
// Share source fields across scopes; only resolving spreads depends on the scope.
function collectFields(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  parentType: Maybe<GraphQLNamedType>,
  selectionSet: SelectionSetNode,
): CollectFieldsResult {
  const { cachedCollectFieldsResults } = ruleContext;
  // A programmatically built document can share a selection-set object between
  // different parent types; their field definitions must not share a cache entry.
  let bySelectionSet = cachedCollectFieldsResults.get(parentType);
  if (!bySelectionSet) {
    bySelectionSet = new Map();
    cachedCollectFieldsResults.set(parentType, bySelectionSet);
  }
  let collectFieldsResult = bySelectionSet.get(selectionSet);
  if (!collectFieldsResult) {
    collectFieldsResult = {
      groupedFieldSet: new AccumulatorMap(),
      spreads: [],
      spreadsByName: new AccumulatorMap(),
    };
    collectFieldsImpl(
      validationContext,
      parentType,
      selectionSet,
      collectFieldsResult,
    );
    bySelectionSet.set(selectionSet, collectFieldsResult);
  }
  return collectFieldsResult;
}

function collectFragmentSelections(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  scopedFragment: VariableScope,
): ScopedSelections {
  const fragment = scopedFragment.definition;
  const fragmentType = typeFromAST(
    validationContext.getSchema(),
    fragment.typeCondition,
  );
  const fields = collectFields(
    validationContext,
    ruleContext,
    fragmentType,
    fragment.selectionSet,
  );
  return getScopedSelections(
    ruleContext,
    fields,
    scopedFragment.variableDefinitions.size !== 0 ? scopedFragment : undefined,
  );
}

function collectFieldsImpl(
  validationContext: ValidationContext,
  parentType: Maybe<GraphQLNamedType>,
  selectionSet: SelectionSetNode,
  result: CollectFieldsResult,
): void {
  for (const selection of selectionSet.selections) {
    switch (selection.kind) {
      case Kind.FIELD: {
        const fieldName = selection.name.value;
        const fieldDef = isCompositeType(parentType)
          ? validationContext.getSchema().getField(parentType, fieldName)
          : undefined;
        const responseName = selection.alias
          ? selection.alias.value
          : fieldName;

        const streamDirective = selection.directives?.find(
          (directive) => directive.name.value === 'stream',
        );
        result.groupedFieldSet.add(responseName, {
          parentType,
          node: selection,
          definition: fieldDef,
          isSimpleLeaf:
            (selection.arguments?.length ?? 0) === 0 &&
            !selection.selectionSet &&
            streamDirective === undefined,
          streamDirective,
        });
        break;
      }
      case Kind.FRAGMENT_SPREAD: {
        if (
          (selection.arguments?.length ?? 0) > 0 &&
          getFragmentGraph(validationContext).closingSpreads.has(selection)
        ) {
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
      case Kind.INLINE_FRAGMENT: {
        const typeCondition = selection.typeCondition;
        const inlineFragmentType = typeCondition
          ? typeFromAST(validationContext.getSchema(), typeCondition)
          : parentType;
        collectFieldsImpl(
          validationContext,
          inlineFragmentType,
          selection.selectionSet,
          result,
        );
        break;
      }
    }
  }
}

// Resolve a source collection's spreads in the enclosing variable scope.
function getScopedSelections(
  ruleContext: RuleContext,
  collectFieldsResult: CollectFieldsResult,
  scope: VariableScope | undefined,
): ScopedSelections {
  const byScope = (collectFieldsResult.byScope ??= new Map());
  const cached = byScope.get(scope);
  if (cached) {
    return cached;
  }

  const distinctFragments = new Set<VariableScope>();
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

function getScopedFragment(
  ruleContext: RuleContext,
  spread: FragmentSpread,
  scope: VariableScope | undefined,
): VariableScope {
  let fragmentSpreadInfo = spread.info;
  if (fragmentSpreadInfo === undefined) {
    const parts: Array<string> = [];
    const values: Array<ValueInfo> = [];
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
    fragmentSpreadInfo = ruleContext.fragmentSpreadInfoByKey.get(
      fragmentSpreadInfoKey,
    );
    if (fragmentSpreadInfo === undefined) {
      fragmentSpreadInfo = {
        values,
        byScope: new Map(),
      };
      ruleContext.fragmentSpreadInfoByKey.set(
        fragmentSpreadInfoKey,
        fragmentSpreadInfo,
      );
    }
    spread.info = fragmentSpreadInfo;
  }

  // The source key fixes the variable names. Any local reference identifies
  // the enclosing scope; otherwise all references are operation variables.
  const variableScope = fragmentSpreadInfo.values.some((value) => {
    // Enclosing scopes can revisit these prepared argument values.
    spendComplexityBudget(ruleContext, 1);
    return usesLocalVariables(ruleContext, value, scope);
  })
    ? scope
    : undefined;
  let fragmentScope = fragmentSpreadInfo.byScope.get(variableScope);
  if (!fragmentSpreadInfo.byScope.has(variableScope)) {
    fragmentScope = getVariableScope(spread.signature);
    fragmentSpreadInfo.byScope.set(variableScope, fragmentScope);
  }
  return fragmentScope ?? spread.signature;
}

function getVariableScope(
  fragmentSignature: Maybe<FragmentSignature>,
): VariableScope | undefined {
  if (!fragmentSignature || fragmentSignature.variableDefinitions.size === 0) {
    return;
  }
  return { ...fragmentSignature };
}

function getFragmentSpreadDescription(
  ruleContext: RuleContext,
  node: FragmentSpreadNode,
): string {
  const description = {
    ...node,
    name: { ...node.name, value: maybeAbbreviate(node.name.value) },
    directives: [],
  };
  // Use the cached representation's length to print only small arguments.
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
  return print(description).slice(3);
}

// Given a series of Conflicts which occurred between two sub-fields, generate
// a single Conflict.
function subfieldConflicts(
  conflicts: ReadonlyArray<Conflict>,
  responseName: string,
  node1: FieldNode,
  node2: FieldNode,
): Maybe<Conflict> {
  if (conflicts.length > 0) {
    // Abbreviate while combining child reasons, not after expanding a whole
    // tree of conflicts.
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

function collectConflictNodes(
  node: FieldNode,
  conflicts: ReadonlyArray<Conflict>,
  side: 'fields1' | 'fields2',
): Array<FieldNode> {
  const nodes = [node];
  for (const conflict of conflicts) {
    const remaining = MAX_CONFLICT_NODES - nodes.length;
    // Locations start with the enclosing field. Take from the end so that
    // truncation favors the deeper fields involved in the conflict.
    const retainedNodes = conflict[side].slice(-remaining);
    nodes.push(...retainedNodes);
    if (nodes.length === MAX_CONFLICT_NODES) {
      break;
    }
  }
  return nodes;
}

function maybeAbbreviate(text: string): string {
  return text.length > MAX_CONFLICT_DETAIL_LENGTH
    ? text.slice(0, MAX_CONFLICT_DETAIL_LENGTH) + '...'
    : text;
}

function spendComplexityBudget(ruleContext: RuleContext, cost: number): void {
  ruleContext.remainingComplexityBudget -= cost;
  /* node:coverage ignore next 3 */
  if (ruleContext.remainingComplexityBudget < 0) {
    throw validationAbortedError;
  }
}

/**
 * A way to keep track of pairs of things where the ordering of the pair
 * matters.
 *
 * Provides a third argument for has/set to allow flagging the pair as
 * weakly or strongly present within the collection.
 *
 * @internal
 */
class OrderedPairSet<T, U> {
  _data: Map<T, Map<U, boolean>>;

  constructor() {
    this._data = new Map();
  }

  has(a: T, b: U, weaklyPresent: boolean): boolean {
    const result = this._data.get(a)?.get(b);
    if (result === undefined) {
      return false;
    }

    return weaklyPresent ? true : weaklyPresent === result;
  }

  add(a: T, b: U, weaklyPresent: boolean): void {
    const map = this._data.get(a);
    if (map === undefined) {
      this._data.set(a, new Map([[b, weaklyPresent]]));
    } else {
      map.set(b, weaklyPresent);
    }
  }
}

/**
 * A way to keep track of pairs of similar things when the ordering of the pair
 * does not matter.
 *
 * @internal
 */
class PairSet<T> {
  _orderedPairSet: OrderedPairSet<T, T>;

  constructor() {
    this._orderedPairSet = new OrderedPairSet();
  }

  has(a: T, b: T, weaklyPresent = false): boolean {
    return (
      this._orderedPairSet.has(a, b, weaklyPresent) ||
      this._orderedPairSet.has(b, a, weaklyPresent)
    );
  }

  add(a: T, b: T, weaklyPresent = false): void {
    this._orderedPairSet.add(a, b, weaklyPresent);
  }
}
