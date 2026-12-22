import addToMap from '../../jsutils/addToMap';
import inspect from '../../jsutils/inspect';
import memoize1 from '../../jsutils/memoize1';

import { GraphQLError } from '../../error/GraphQLError';

import type {
  ArgumentNode,
  FieldNode,
  FragmentDefinitionNode,
  NameNode,
  SelectionSetNode,
  ValueNode,
} from '../../language/ast';
import { isNode } from '../../language/ast';
import { Kind } from '../../language/kinds';
import type { ASTVisitor } from '../../language/visitor';

import type {
  GraphQLField,
  GraphQLNamedType,
  GraphQLOutputType,
} from '../../type/definition';
import {
  getNamedType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
} from '../../type/definition';

import { typeFromAST } from '../../utilities/typeFromAST';

import { validationAbortedError } from '../validationAbortedError';
import type { ValidationContext } from '../ValidationContext';

// Keep diagnostic detail bounded independently of document size.
const MAX_CONFLICT_DETAIL_LENGTH = 1000;
const MAX_CONFLICT_NODES = 20;
// v15 has no default validation error limit. Bound this rule's reporting locally.
const MAX_REPORTED_CONFLICTS = 100;

// Meter work that can grow through repeated comparisons.
// Collecting a selection set's fields is cached and is not charged.
const MAX_COMPLEXITY_BUDGET = 500_000;

/**
 * Overlapping fields can be merged
 *
 * A selection set is only valid if all fields (including spreading any
 * fragments) either correspond to distinct response names or can be merged
 * without ambiguity.
 */
export function OverlappingFieldsCanBeMergedRule(
  validationContext: ValidationContext,
): ASTVisitor {
  const ruleContext: RuleContext = {
    // Reuse comparisons between fragment definitions in either order.
    comparedFragmentPairs: new PairSet(),

    // Reuse the fields and fragment definitions collected for a selection set
    // under a given parent type. The parent type determines the field definitions.
    cachedCollectFieldsResults: new Map(),
    stringifiedValues: new Map(),
    // Check each group once, even when several groups overlap it.
    hasOnlyCompatibleSimpleFields: memoize1(
      (fields: $ReadOnlyArray<FieldDetails>) =>
        fields.every((field) =>
          areCompatibleSimpleFields(ruleContext, fields[0], field),
        ),
    ),
    remainingComplexityBudget: MAX_COMPLEXITY_BUDGET,
  };

  let reportedConflicts = 0;

  return {
    SelectionSet(selectionSet, _key, parent) {
      // Inline fragments are flattened into their enclosing response level.
      // Their fields' own selection sets are still visited independently.
      if (parent && 'kind' in parent && parent.kind === Kind.INLINE_FRAGMENT) {
        return;
      }
      if (
        selectionSet.selections.length === 0 ||
        (selectionSet.selections.length === 1 &&
          selectionSet.selections[0].kind !== Kind.INLINE_FRAGMENT)
      ) {
        return;
      }
      const conflicts = findConflictsWithinSelectionSet(
        validationContext,
        ruleContext,
        validationContext.getParentType(),
        selectionSet,
      );
      for (const { responseName, reason, fields1, fields2 } of conflicts) {
        if (reportedConflicts >= MAX_REPORTED_CONFLICTS) {
          throw validationAbortedError;
        }
        reportedConflicts++;
        validationContext.reportError(
          new GraphQLError(
            `Fields "${maybeAbbreviate(
              responseName,
            )}" conflict because ${reason}. Use different aliases on the fields to fetch both if this was intentional.`,
            fields1.concat(fields2),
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
  parentType: ?GraphQLNamedType;
  node: FieldNode;
  definition: ?GraphQLField<mixed, mixed>;
  info?: FieldInfo;
  isSimpleLeaf: boolean;
}
interface FieldInfo {
  typeString?: string;
  namedType: ?GraphQLNamedType;
  // A null reason means the field names and arguments match.
  comparisons: Map<FieldInfo, string | null>;
  arguments: ArgumentNodes | void;
}
type ArgumentNodes = $ReadOnlyArray<ArgumentNode>;
type GroupedFieldSet = Map<string, Array<FieldDetails>>;
interface CollectFieldsResult {
  groupedFieldSet: GroupedFieldSet;
  fragments: Array<FragmentDefinitionNode>;
  comparedFragments?: Map<FragmentDefinitionNode, boolean>;
  overlappingFields?: Map<
    CollectFieldsResult,
    Array<OverlappingGroup<FieldDetails>>,
  >;
}
interface OverlappingGroup<T> {
  name: string;
  first: $ReadOnlyArray<T>;
  second: $ReadOnlyArray<T>;
}
interface RuleContext {
  hasOnlyCompatibleSimpleFields: (
    fields: $ReadOnlyArray<FieldDetails>,
  ) => boolean;
  remainingComplexityBudget: number;
  stringifiedValues: Map<ValueNode, string>;
  comparedFragmentPairs: PairSet<FragmentDefinitionNode>;
  cachedCollectFieldsResults: Map<
    ?GraphQLNamedType,
    Map<SelectionSetNode, CollectFieldsResult>,
  >;
}

/**
 * Find all conflicts found "within" a selection set, including those found
 * via spreading in fragments. Called when visiting each SelectionSet in the
 * GraphQL Document.
 *
 * Algorithm:
 *
 * Conflicts occur when two fields exist in a query which will produce the same
 * response name, but represent differing values, thus creating a conflict.
 * The algorithm below finds all conflicts via making a series of comparisons
 * between fields. In order to compare as few fields as possible, this makes
 * a series of comparisons "within" sets of fields and "between" sets of fields.
 *
 * Given any selection set, a collection produces both a set of fields by
 * also including all inline fragments, as well as a list of fragments
 * referenced by fragment spreads.
 *
 * A) Each selection set represented in the document first compares "within" its
 * collected set of fields, finding any conflicts between every pair of
 * overlapping fields.
 * Note: This is the *only time* that the fields "within" a set are compared
 * to each other. After this only fields "between" sets are compared.
 *
 * B) Also, if any fragment is referenced in a selection set, then a
 * comparison is made "between" the original set of fields and the
 * referenced fragment.
 *
 * C) Also, if multiple fragments are referenced, then comparisons
 * are made "between" each referenced fragment.
 *
 * D) When comparing "between" a set of fields and a referenced fragment, first
 * a comparison is made between each field in the original set of fields and
 * each field in the referenced set of fields.
 *
 * E) Also, if any fragment is referenced in the referenced selection set,
 * then a comparison is made "between" the original set of fields and the
 * referenced fragment (recursively referring to step D).
 *
 * F) When comparing "between" two fragments, first a comparison is made between
 * each field in the first referenced set of fields and each field in the
 * second referenced set of fields.
 *
 * G) Also, any fragments referenced by the first must be compared to the
 * second, and any fragments referenced by the second must be compared to the
 * first (recursively referring to step F).
 *
 * H) When comparing two fields, if both have selection sets, then a comparison
 * is made "between" both selection sets, first comparing the set of fields in
 * the first selection set with the set of fields in the second.
 *
 * I) Also, if any fragment is referenced in either selection set, then a
 * comparison is made "between" the other set of fields and the
 * referenced fragment.
 *
 * J) Also, if two fragments are referenced in both selection sets, then a
 * comparison is made "between" the two fragments.
 */
function findConflictsWithinSelectionSet(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  parentType: ?GraphQLNamedType,
  selectionSet: SelectionSetNode,
): Array<Conflict> {
  const conflicts: Array<Conflict> = [];

  const collectFieldsResult = collectFields(
    validationContext,
    ruleContext,
    parentType,
    selectionSet,
  );

  // (A) Find find all conflicts "within" the fields of this selection set.
  // Note: this is the *only place* `collectConflictsWithin` is called.
  collectConflictsWithin(
    validationContext,
    conflicts,
    ruleContext,
    collectFieldsResult,
  );

  // Compare fragment uses only with fields or another spread.
  if (
    collectFieldsResult.fragments.length !== 0 &&
    (collectFieldsResult.groupedFieldSet.size !== 0 ||
      collectFieldsResult.fragments.length > 1)
  ) {
    // (B) Then collect conflicts between these fields and those represented by
    // each referenced fragment.
    for (let i = 0; i < collectFieldsResult.fragments.length; i++) {
      collectConflictsBetweenFieldsAndFragment(
        validationContext,
        conflicts,
        ruleContext,
        false,
        collectFieldsResult,
        collectFieldsResult.fragments[i],
      );
      // (C) Then compare this fragment with all other fragments found in this
      // selection set to collect conflicts between fragments spread together.
      // This compares each item in the list of fragments to every other
      // item in that same list (except for itself).
      for (let j = i + 1; j < collectFieldsResult.fragments.length; j++) {
        collectConflictsBetweenFragments(
          validationContext,
          conflicts,
          ruleContext,
          false,
          collectFieldsResult.fragments[i],
          collectFieldsResult.fragments[j],
        );
      }
    }
  }
  return conflicts;
}

// Collect all conflicts found between a set of fields and a fragment reference
// including via spreading in any nested fragments.
function collectConflictsBetweenFieldsAndFragment(
  validationContext: ValidationContext,
  conflicts: Array<Conflict>,
  ruleContext: RuleContext,
  areMutuallyExclusive: boolean,
  collectFieldsResult: CollectFieldsResult,
  fragment: FragmentDefinitionNode,
): void {
  // Callers can enumerate more field-map/fragment pairs than document nodes.
  // Count attempts even when an empty collection or the pair cache skips them.
  spendComplexityBudget(ruleContext, 1);

  if (collectFieldsResult.groupedFieldSet.size === 0) {
    return;
  }

  const comparedFragments =
    collectFieldsResult.comparedFragments ??
    (collectFieldsResult.comparedFragments = new Map());
  // Memoize so the fields and fragments are not compared for conflicts more
  // than once.
  const compared = comparedFragments.get(fragment);
  // Only a non-exclusive comparison can be reused for overlapping parents.
  if (compared === false || (areMutuallyExclusive && compared === true)) {
    return;
  }
  comparedFragments.set(fragment, areMutuallyExclusive);

  const collectFieldsResult2 = collectFragmentFields(
    validationContext,
    ruleContext,
    fragment,
  );

  // Do not compare a fragment's collectFieldsResult to itself.
  if (collectFieldsResult === collectFieldsResult2) {
    return;
  }

  // (D) First collect any conflicts between the provided collection of fields
  // and the collection of fields represented by the given fragment.
  collectConflictsBetween(
    validationContext,
    conflicts,
    ruleContext,
    areMutuallyExclusive,
    collectFieldsResult,
    collectFieldsResult2,
  );

  // (E) Then collect any conflicts between the provided collection of fields
  // and any fragments found in the given fragment.
  for (let i = 0; i < collectFieldsResult2.fragments.length; i++) {
    const referencedFragment = collectFieldsResult2.fragments[i];

    collectConflictsBetweenFieldsAndFragment(
      validationContext,
      conflicts,
      ruleContext,
      areMutuallyExclusive,
      collectFieldsResult,
      referencedFragment,
    );
  }
}

// Collect all conflicts found between two fragments, including via spreading in
// any nested fragments.
function collectConflictsBetweenFragments(
  validationContext: ValidationContext,
  conflicts: Array<Conflict>,
  ruleContext: RuleContext,
  areMutuallyExclusive: boolean,
  fragment1: FragmentDefinitionNode,
  fragment2: FragmentDefinitionNode,
): void {
  // Count attempted fragment pairs, including identity and cache hits.
  spendComplexityBudget(ruleContext, 2);

  const { comparedFragmentPairs } = ruleContext;
  // No need to compare a fragment to itself.
  if (fragment1 === fragment2) {
    return;
  }

  // Memoize so two fragments are not compared for conflicts more than once.
  if (comparedFragmentPairs.has(fragment1, fragment2, areMutuallyExclusive)) {
    return;
  }
  comparedFragmentPairs.add(fragment1, fragment2, areMutuallyExclusive);

  const collectFieldsResult1 = collectFragmentFields(
    validationContext,
    ruleContext,
    fragment1,
  );
  const collectFieldsResult2 = collectFragmentFields(
    validationContext,
    ruleContext,
    fragment2,
  );

  // (F) First, collect all conflicts between these two collections of fields
  // (not including any nested fragments).
  collectConflictsBetween(
    validationContext,
    conflicts,
    ruleContext,
    areMutuallyExclusive,
    collectFieldsResult1,
    collectFieldsResult2,
  );

  // (G) Then collect conflicts between the first fragment and any nested
  // fragments spread in the second fragment.
  for (let j = 0; j < collectFieldsResult2.fragments.length; j++) {
    collectConflictsBetweenFragments(
      validationContext,
      conflicts,
      ruleContext,
      areMutuallyExclusive,
      fragment1,
      collectFieldsResult2.fragments[j],
    );
  }

  // (G) Then collect conflicts between the second fragment and any nested
  // fragments spread in the first fragment.
  for (let i = 0; i < collectFieldsResult1.fragments.length; i++) {
    collectConflictsBetweenFragments(
      validationContext,
      conflicts,
      ruleContext,
      areMutuallyExclusive,
      collectFieldsResult1.fragments[i],
      fragment2,
    );
  }
}

// Find all conflicts found between two selection sets, including those found
// via spreading in fragments. Called when determining if conflicts exist
// between the sub-fields of two overlapping fields.
function findConflictsBetweenSubSelectionSets(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  areMutuallyExclusive: boolean,
  parentType1: ?GraphQLNamedType,
  selectionSet1: SelectionSetNode,
  parentType2: ?GraphQLNamedType,
  selectionSet2: SelectionSetNode,
): Array<Conflict> {
  const conflicts: Array<Conflict> = [];

  const collectFieldsResult1 = collectFields(
    validationContext,
    ruleContext,
    parentType1,
    selectionSet1,
  );
  const collectFieldsResult2 = collectFields(
    validationContext,
    ruleContext,
    parentType2,
    selectionSet2,
  );

  // (H) First, collect all conflicts between these two collections of field.
  collectConflictsBetween(
    validationContext,
    conflicts,
    ruleContext,
    areMutuallyExclusive,
    collectFieldsResult1,
    collectFieldsResult2,
  );

  // (I) Then collect conflicts between the first collection of fields and
  // those referenced by each fragment name associated with the second.
  if (collectFieldsResult2.fragments.length !== 0) {
    for (let j = 0; j < collectFieldsResult2.fragments.length; j++) {
      collectConflictsBetweenFieldsAndFragment(
        validationContext,
        conflicts,
        ruleContext,
        areMutuallyExclusive,
        collectFieldsResult1,
        collectFieldsResult2.fragments[j],
      );
    }
  }

  // (I) Then collect conflicts between the second collection of fields and
  // those referenced by each fragment name associated with the first.
  if (collectFieldsResult1.fragments.length !== 0) {
    for (let i = 0; i < collectFieldsResult1.fragments.length; i++) {
      collectConflictsBetweenFieldsAndFragment(
        validationContext,
        conflicts,
        ruleContext,
        areMutuallyExclusive,
        collectFieldsResult2,
        collectFieldsResult1.fragments[i],
      );
    }
  }

  // (J) Also collect conflicts between any fragments by the first and
  // fragments by the second. This compares each item in the first set of
  // fragments to each item in the second set of fragments.
  for (let i = 0; i < collectFieldsResult1.fragments.length; i++) {
    for (let j = 0; j < collectFieldsResult2.fragments.length; j++) {
      collectConflictsBetweenFragments(
        validationContext,
        conflicts,
        ruleContext,
        areMutuallyExclusive,
        collectFieldsResult1.fragments[i],
        collectFieldsResult2.fragments[j],
      );
    }
  }
  return conflicts;
}

// Collect all Conflicts "within" one collection of fields.
function collectConflictsWithin(
  validationContext: ValidationContext,
  conflicts: Array<Conflict>,
  ruleContext: RuleContext,
  collectFieldsResult: CollectFieldsResult,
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
        field2,
      );
      if (conflict) {
        conflicts.push(conflict);
      }
    },
    ruleContext.hasOnlyCompatibleSimpleFields,
  );
}

function forEachPairWithin<T>(
  groups: $ReadOnlyMap<string, $ReadOnlyArray<T>>,
  visit: (name: string, first: T, second: T) => void,
  canSkipGroup: (group: $ReadOnlyArray<T>) => boolean,
): void {
  groups.forEach((selections, name) => {
    if (selections.length < 2 || canSkipGroup(selections)) {
      return;
    }
    for (let i = 0; i < selections.length; i++) {
      for (let j = i + 1; j < selections.length; j++) {
        visit(name, selections[i], selections[j]);
      }
    }
  });
}

// Collect all Conflicts between two collections of fields. This is similar to,
// but different from the `collectConflictsWithin` function above. This check
// assumes that `collectConflictsWithin` has already been called on each
// provided collection of fields. This is true because this validator traverses
// each individual selection set.
function collectConflictsBetween(
  validationContext: ValidationContext,
  conflicts: Array<Conflict>,
  ruleContext: RuleContext,
  parentFieldsAreMutuallyExclusive: boolean,
  collectFieldsResult1: CollectFieldsResult,
  collectFieldsResult2: CollectFieldsResult,
): void {
  if (
    collectFieldsResult1.groupedFieldSet.size === 0 ||
    collectFieldsResult2.groupedFieldSet.size === 0
  ) {
    return;
  }

  forEachPairBetween(
    getOverlappingFields(
      ruleContext,
      collectFieldsResult1,
      collectFieldsResult2,
    ),
    (responseName, field1, field2) => {
      const conflict = findConflict(
        validationContext,
        ruleContext,
        parentFieldsAreMutuallyExclusive,
        responseName,
        field1,
        field2,
      );
      if (conflict) {
        conflicts.push(conflict);
      }
    },
  );
}

function forEachPairBetween<T>(
  overlaps: $ReadOnlyArray<OverlappingGroup<T>>,
  visit: (name: string, first: T, second: T) => void,
): void {
  for (const group of overlaps) {
    for (const selection1 of group.first) {
      for (const selection2 of group.second) {
        visit(group.name, selection1, selection2);
      }
    }
  }
}

// The collections belong to this validation. Cache their matching fields
// on the first collection so repeated comparisons can reuse them.
function getOverlappingFields(
  ruleContext: RuleContext,
  first: CollectFieldsResult,
  second: CollectFieldsResult,
): Array<OverlappingGroup<FieldDetails>> {
  const cache =
    first.overlappingFields ?? (first.overlappingFields = new Map());
  const cached = cache.get(second);
  if (cached !== undefined) {
    return cached;
  }

  const overlappingFields: Array<OverlappingGroup<FieldDetails>> = [];
  first.groupedFieldSet.forEach((fields1, responseName) => {
    // A field map can participate in many distinct comparisons.
    spendComplexityBudget(ruleContext, 1);
    const fields2 = second.groupedFieldSet.get(responseName);
    if (fields2 !== undefined) {
      if (
        areCompatibleSimpleFields(ruleContext, fields1[0], fields2[0]) &&
        (fields1.length === 1 ||
          ruleContext.hasOnlyCompatibleSimpleFields(fields1)) &&
        (fields2.length === 1 ||
          ruleContext.hasOnlyCompatibleSimpleFields(fields2))
      ) {
        return;
      }
      overlappingFields.push({
        name: responseName,
        first: fields1,
        second: fields2,
      });
    }
  });
  cache.set(second, overlappingFields);
  return overlappingFields;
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
  fieldDetails2: FieldDetails,
): ?Conflict {
  const {
    parentType: parentType1,
    node: node1,
    definition: def1,
  } = fieldDetails1;
  const {
    parentType: parentType2,
    node: node2,
    definition: def2,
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
  if (!areMutuallyExclusive) {
    const fieldInfo1 = getFieldInfo(fieldDetails1);
    const fieldInfo2 = getFieldInfo(fieldDetails2);
    let reason = fieldInfo1.comparisons.get(fieldInfo2);
    if (reason === undefined) {
      // Two aliases must refer to the same field with the same arguments.
      const name1 = node1.name.value;
      const name2 = node2.name.value;
      reason =
        name1 !== name2
          ? `"${maybeAbbreviate(name1)}" and "${maybeAbbreviate(
              name2,
            )}" are different fields`
          : sameArguments(
              ruleContext,
              fieldInfo1.arguments,
              fieldInfo2.arguments,
            )
          ? null
          : 'they have differing arguments';
      fieldInfo1.comparisons.set(fieldInfo2, reason);
    }
    if (reason !== null) {
      return {
        responseName,
        reason,
        fields1: [node1],
        fields2: [node2],
      };
    }
  }

  // The return type for each field.
  const type1 = def1?.type;
  const type2 = def2?.type;

  if (type1 && type2 && doTypesConflict(ruleContext, type1, type2)) {
    const fieldInfo1 = getFieldInfo(fieldDetails1);
    const fieldInfo2 = getFieldInfo(fieldDetails2);
    const type1String =
      fieldInfo1.typeString ?? (fieldInfo1.typeString = inspect(type1));
    const type2String =
      fieldInfo2.typeString ?? (fieldInfo2.typeString = inspect(type2));
    return {
      responseName,
      reason: `they return conflicting types "${type1String}" and "${type2String}"`,
      fields1: [node1],
      fields2: [node2],
    };
  }

  // Collect and compare sub-fields. Use the same "visited fragment names" list
  // for both collections so fields in a fragment reference are never
  // compared to themselves.
  const selectionSet1 = node1.selectionSet;
  const selectionSet2 = node2.selectionSet;
  if (selectionSet1 && selectionSet2) {
    const conflicts = findConflictsBetweenSubSelectionSets(
      validationContext,
      ruleContext,
      areMutuallyExclusive,
      getFieldInfo(fieldDetails1).namedType,
      selectionSet1,
      getFieldInfo(fieldDetails2).namedType,
      selectionSet2,
    );
    return subfieldConflicts(conflicts, responseName, node1, node2);
  }
}

// Prepare arguments only when a field overlaps.
function getFieldInfo(fieldDetails: FieldDetails): FieldInfo {
  if (fieldDetails.info === undefined) {
    fieldDetails.info = {
      comparisons: new Map(),
      namedType: getNamedType(fieldDetails.definition?.type),
      arguments: getSortedArguments(fieldDetails.node.arguments),
    };
  }
  return fieldDetails.info;
}

// Keep repeated arguments in source order so each occurrence is compared.
function getSortedArguments(args: ArgumentNodes | void): ArgumentNodes | void {
  if (args === undefined || args.length === 0) {
    return;
  }
  if (args.length === 1) {
    return args;
  }

  // Node 10 does not guarantee a stable sort for equal names.
  return args
    .map((_, i) => i)
    .sort((i, j) => compareByName(args[i], args[j]) || i - j)
    .map((i) => args[i]);
}

function compareByName(
  first: { +name: NameNode, ... },
  second: { +name: NameNode, ... },
): number {
  if (first.name.value === second.name.value) {
    return 0;
  }
  return first.name.value < second.name.value ? -1 : 1;
}

function sameArguments(
  ruleContext: RuleContext,
  args1: ArgumentNodes | void,
  args2: ArgumentNodes | void,
): boolean {
  if (args1 === undefined) {
    return args2 === undefined;
  }
  if (args2 === undefined || args1.length !== args2.length) {
    return false;
  }
  return args1.every((arg1, i) => {
    // A prepared argument list can participate in many field-pair comparisons.
    spendComplexityBudget(ruleContext, 1);
    const arg2 = args2[i];
    return (
      arg1.name.value === arg2.name.value &&
      stringifyValue(ruleContext, arg1.value) ===
        stringifyValue(ruleContext, arg2.value)
    );
  });
}

function stringifyValue(ruleContext: RuleContext, value: ValueNode): string {
  const cached = ruleContext.stringifiedValues.get(value);
  if (cached !== undefined) {
    return cached;
  }
  const result = JSON.stringify(value, (_key, node) => {
    if (!isNode(node)) {
      return node;
    }
    switch (node.kind) {
      case Kind.VARIABLE:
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
  ruleContext.stringifiedValues.set(value, result);
  return result;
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
// name to field nodes and definitions) as well as a list of fragments
// referenced via fragment spreads.
function collectFields(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  parentType: ?GraphQLNamedType,
  selectionSet: SelectionSetNode,
): CollectFieldsResult {
  const { cachedCollectFieldsResults } = ruleContext;
  // A programmatically built document can share a selection-set object between
  // different parent types; their field definitions must not share a cache entry.
  let bySelectionSet = cachedCollectFieldsResults.get(parentType);
  if (bySelectionSet === undefined) {
    bySelectionSet = new Map();
    cachedCollectFieldsResults.set(parentType, bySelectionSet);
  }
  const cached = bySelectionSet.get(selectionSet);
  if (cached) {
    return cached;
  }
  const fieldDetails: GroupedFieldSet = new Map();
  const fragments: Set<FragmentDefinitionNode> = new Set();
  collectFieldsImpl(
    validationContext,
    parentType,
    selectionSet,
    fieldDetails,
    fragments,
  );
  const result: CollectFieldsResult = {
    groupedFieldSet: fieldDetails,
    fragments: Array.from(fragments),
  };
  bySelectionSet.set(selectionSet, result);
  return result;
}

// Given a reference to a fragment, return the represented collection of fields
// as well as a list of nested fragments referenced via fragment spreads.
function collectFragmentFields(
  validationContext: ValidationContext,
  ruleContext: RuleContext,
  fragment: FragmentDefinitionNode,
) {
  const fragmentType = typeFromAST(
    validationContext.getSchema(),
    fragment.typeCondition,
  );
  return collectFields(
    validationContext,
    ruleContext,
    fragmentType,
    fragment.selectionSet,
  );
}

function collectFieldsImpl(
  validationContext: ValidationContext,
  parentType: ?GraphQLNamedType,
  selectionSet: SelectionSetNode,
  fieldDetails: GroupedFieldSet,
  fragments: Set<FragmentDefinitionNode>,
): void {
  for (const selection of selectionSet.selections) {
    switch (selection.kind) {
      case Kind.FIELD: {
        const fieldName = selection.name.value;
        let fieldDef;
        if (isObjectType(parentType) || isInterfaceType(parentType)) {
          fieldDef = parentType.getFields()[fieldName];
        }
        const responseName = selection.alias
          ? selection.alias.value
          : fieldName;
        addToMap(fieldDetails, responseName, {
          parentType,
          node: selection,
          definition: fieldDef,
          isSimpleLeaf:
            (selection.arguments?.length ?? 0) === 0 && !selection.selectionSet,
        });
        break;
      }
      case Kind.FRAGMENT_SPREAD: {
        const fragment = validationContext.getFragment(selection.name.value);
        if (fragment) {
          fragments.add(fragment);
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
          fieldDetails,
          fragments,
        );
        break;
      }
    }
  }
}

// Given a series of Conflicts which occurred between two sub-fields, generate
// a single Conflict.
function subfieldConflicts(
  conflicts: $ReadOnlyArray<Conflict>,
  responseName: string,
  node1: FieldNode,
  node2: FieldNode,
): ?Conflict {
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

function collectConflictNodes(
  node: FieldNode,
  conflicts: $ReadOnlyArray<Conflict>,
  side: 'fields1' | 'fields2',
): Array<FieldNode> {
  const nodes = [node];
  for (const conflict of conflicts) {
    const remaining = MAX_CONFLICT_NODES - nodes.length;
    // Locations start with the enclosing field. Take from the end so that
    // truncation favors the deeper fields involved in the conflict.
    const retainedNodes = (side === 'fields1'
      ? conflict.fields1
      : conflict.fields2
    ).slice(-remaining);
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
  /* istanbul ignore if -- exercised by private complexity calibration */
  if (ruleContext.remainingComplexityBudget < 0) {
    throw validationAbortedError;
  }
}

/**
 * A way to keep track of pairs of things when the ordering of the pair does
 * not matter. We do this by maintaining a sort of double adjacency sets.
 */
class PairSet<T> {
  _data: Map<T, Map<T, boolean>>;

  constructor() {
    this._data = new Map();
  }

  has(a: T, b: T, weaklyPresent: boolean): boolean {
    return this._has(a, b, weaklyPresent) || this._has(b, a, weaklyPresent);
  }

  _has(a: T, b: T, weaklyPresent: boolean): boolean {
    const result = this._data.get(a)?.get(b);
    if (result === undefined) {
      return false;
    }

    return weaklyPresent ? true : weaklyPresent === result;
  }

  add(a: T, b: T, weaklyPresent: boolean): void {
    const map = this._data.get(a);
    if (map === undefined) {
      this._data.set(a, new Map([[b, weaklyPresent]]));
    } else {
      map.set(b, weaklyPresent);
    }
  }
}
