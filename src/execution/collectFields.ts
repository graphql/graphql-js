import { AccumulatorMap } from '../jsutils/AccumulatorMap.ts';
import { memoize3 } from '../jsutils/memoize3.ts';
import type { ObjMap, ReadOnlyObjMap } from '../jsutils/ObjMap.ts';
import { SuggestionBudget } from '../jsutils/suggestionList.ts';

import type {
  DirectiveNode,
  FieldNode,
  FragmentDefinitionNode,
  FragmentSpreadNode,
  InlineFragmentNode,
  SelectionSetNode,
  ValueNode,
} from '../language/ast.ts';
import { Kind } from '../language/kinds.ts';

import type { GraphQLObjectType } from '../type/definition.ts';
import { isAbstractType } from '../type/definition.ts';
import {
  GraphQLDeferDirective,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
} from '../type/directives.ts';
import type { GraphQLSchema } from '../type/schema.ts';

import { typeFromAST } from '../utilities/typeFromAST.ts';

import type { ValidatedExecutionArgs } from './ExecutionArgs.ts';
import type { GraphQLVariableSignature } from './getVariableSignature.ts';
import type { VariableValues } from './values.ts';
import { getArgumentValues, getFragmentVariableValues } from './values.ts';

/**
 * Default maximum number of delivery groups per response key.
 * @internal
 */
export const DEFAULT_MAX_GROUPS_PER_FIELD = 100;

// When distinct deferred visits to one named fragment exceed this limit,
// execute all new defers inline at this response position.
const MAX_DEFERRED_VISITS_PER_FRAGMENT = 100;

/** @internal */
export interface DeferUsage {
  directiveNode: DirectiveNode;
  label: string | undefined;
  parentDeferUsage: DeferUsage | undefined;
  // Only a shallower defer can be an ancestor of another defer on the same field.
  depth: number;
  // Skip parent links when looking up an ancestor at a selected depth.
  jump: DeferUsage | undefined;
}

/**
 * Variables bound by a single fragment spread.
 *
 * @internal
 */
export interface FragmentVariableValues {
  /**
   * One entry per declaration, so even a fragment variable with no value
   * shadows an operation variable of the same name.
   */
  readonly sources: ReadOnlyObjMap<FragmentVariableValueSource>;
  /** Runtime values used to coerce arguments, including fragment defaults. */
  readonly coerced: ReadOnlyObjMap<unknown>;
}

/**
 * `replaceVariables()` uses the original spread argument to substitute a
 * fragment variable inside a custom scalar literal.
 *
 * @internal
 */
export interface FragmentVariableValueSource {
  /** Supplies the default literal when `value` is absent. */
  readonly signature: GraphQLVariableSignature;
  /**
   * The spread argument as written, including explicit `null`. Absent when
   * the argument was omitted or the variable it names has no value.
   */
  readonly value?: ValueNode;
  /**
   * If a fragment spreads `...Inner(id: $outerId)`, the supplied arguments
   * share this reference to the caller's variables. To replace `$id` in
   * `search(filter: { id: $id })` inside `Inner`, `replaceVariables()` looks
   * up `$outerId` in the caller's scope.
   */
  readonly fragmentVariableValues?: FragmentVariableValues;
}

/** @internal */
export interface FieldDetails {
  node: FieldNode;
  deferUsage?: DeferUsage | undefined;
  // Maximum groups for each subfield, including the current payload.
  maxGroupsPerField?: number | undefined;
  /** Variables in scope for this field's arguments and directives. */
  fragmentVariableValues?: FragmentVariableValues | undefined;
}

/** @internal */
export type FieldDetailsList = ReadonlyArray<FieldDetails>;

/** @internal */
export type GroupedFieldSet = ReadonlyMap<string, FieldDetailsList>;

/** @internal */
export interface FragmentDetails {
  definition: FragmentDefinitionNode;
  variableSignatures?: ObjMap<GraphQLVariableSignature> | undefined;
}

type VisitedFragmentNames = Map<string, Set<DirectiveNode | null>>;

interface CollectFieldsContext {
  schema: GraphQLSchema;
  fragments: ObjMap<FragmentDetails>;
  variableValues: VariableValues;
  runtimeType: GraphQLObjectType;
  visitedFragmentNames: VisitedFragmentNames;
  hideSuggestions: boolean;
  suggestionBudget: SuggestionBudget;
  forbiddenDirectiveInstances: Array<DirectiveNode>;
  forSubscriptionValidation: boolean;
  inlineNewDefers?: boolean;
}

/**
 * Given a selectionSet, collects all of the fields and returns them.
 *
 * CollectFields requires the "runtime type" of an object. For a field that
 * returns an Interface or Union type, the "runtime type" will be the actual
 * object type returned by that field.
 *
 * @internal
 */
// eslint-disable-next-line max-params
export function collectFields(
  schema: GraphQLSchema,
  fragments: ObjMap<FragmentDetails>,
  variableValues: VariableValues,
  runtimeType: GraphQLObjectType,
  selectionSet: SelectionSetNode,
  hideSuggestions: boolean,
  forSubscriptionValidation = false,
  visit: typeof visitSelectionSets = visitSelectionSets,
  suggestionBudget: SuggestionBudget = new SuggestionBudget(),
): {
  groupedFieldSet: GroupedFieldSet;
  newDeferUsages: ReadonlyArray<DeferUsage>;
  forbiddenDirectiveInstances: ReadonlyArray<DirectiveNode>;
} {
  const groupedFieldSet = new AccumulatorMap<string, FieldDetails>();
  const newDeferUsages: Array<DeferUsage> = [];
  const context: CollectFieldsContext = {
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
    newDeferUsages: finishDeferUsages(
      groupedFieldSet,
      newDeferUsages,
      context.inlineNewDefers,
    ),
    forbiddenDirectiveInstances: context.forbiddenDirectiveInstances,
  };
}

/** @internal */
export type SubfieldCollector = (
  args: ValidatedExecutionArgs,
  returnType: GraphQLObjectType,
  fieldDetailsList: FieldDetailsList,
) => ReturnType<typeof collectSubfields>;

/** @internal */
export function createSubfieldCollector(
  suggestionBudget?: SuggestionBudget,
): SubfieldCollector {
  return memoize3((args, returnType, fieldDetailsList) =>
    collectSubfields(
      args.schema,
      args.fragments,
      args.variableValues,
      returnType,
      fieldDetailsList,
      args.hideSuggestions,
      suggestionBudget,
    ),
  );
}

/**
 * Given an array of field nodes, collects all of the subfields of the passed
 * in fields, and returns them at the end.
 *
 * CollectSubFields requires the "return type" of an object. For a field that
 * returns an Interface or Union type, the "return type" will be the actual
 * object type returned by that field.
 *
 * @internal
 */
// eslint-disable-next-line max-params
export function collectSubfields(
  schema: GraphQLSchema,
  fragments: ObjMap<FragmentDetails>,
  variableValues: VariableValues,
  returnType: GraphQLObjectType,
  fieldDetailsList: FieldDetailsList,
  hideSuggestions: boolean,
  suggestionBudget: SuggestionBudget = new SuggestionBudget(),
): {
  groupedFieldSet: GroupedFieldSet;
  newDeferUsages: ReadonlyArray<DeferUsage>;
} {
  const context: CollectFieldsContext = {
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
  const subGroupedFieldSet = new AccumulatorMap<string, FieldDetails>();
  const newDeferUsages: Array<DeferUsage> = [];

  for (const fieldDetail of fieldDetailsList) {
    const selectionSet = fieldDetail.node.selectionSet;
    if (selectionSet) {
      const { deferUsage, fragmentVariableValues } = fieldDetail;
      visitSelectionSets(
        context,
        selectionSet,
        subGroupedFieldSet,
        newDeferUsages,
        deferUsage,
        fragmentVariableValues,
        undefined,
        fieldDetail,
      );
    }
  }

  return {
    groupedFieldSet: subGroupedFieldSet,
    newDeferUsages: finishDeferUsages(
      subGroupedFieldSet,
      newDeferUsages,
      context.inlineNewDefers,
    ),
  };
}

/** @internal */
// eslint-disable-next-line max-params
export function visitSelectionSets(
  context: CollectFieldsContext,
  selectionSet: SelectionSetNode,
  groupedFieldSet: AccumulatorMap<string, FieldDetails>,
  newDeferUsages: Array<DeferUsage>,
  deferUsage?: DeferUsage,
  fragmentVariableValues?: FragmentVariableValues,
  recurse: typeof visitSelectionSets = visitSelectionSets,
  parentField?: FieldDetails,
): void {
  const {
    schema,
    fragments,
    variableValues,
    runtimeType,
    visitedFragmentNames,
    hideSuggestions,
    suggestionBudget,
  } = context;
  const maxGroupsPerField = parentField?.maxGroupsPerField;

  for (const selection of selectionSet.selections) {
    switch (selection.kind) {
      case Kind.FIELD: {
        if (
          !shouldIncludeNode(
            context,
            selection,
            variableValues,
            fragmentVariableValues,
          )
        ) {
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
        if (
          !shouldIncludeNode(
            context,
            selection,
            variableValues,
            fragmentVariableValues,
          ) ||
          !doesFragmentConditionMatch(schema, selection, runtimeType)
        ) {
          continue;
        }

        const newDeferUsage = getDeferUsage(
          context,
          fragmentVariableValues,
          selection,
          deferUsage,
        );

        if (newDeferUsage) {
          newDeferUsages.push(newDeferUsage);
        }
        recurse(
          context,
          selection.selectionSet,
          groupedFieldSet,
          newDeferUsages,
          newDeferUsage ?? deferUsage,
          fragmentVariableValues,
          recurse,
          parentField,
        );

        break;
      }
      case Kind.FRAGMENT_SPREAD: {
        const fragName = selection.name.value;

        if (
          !shouldIncludeNode(
            context,
            selection,
            variableValues,
            fragmentVariableValues,
          )
        ) {
          continue;
        }

        const fragment = fragments[fragName];
        if (
          fragment == null ||
          !doesFragmentConditionMatch(schema, fragment.definition, runtimeType)
        ) {
          continue;
        }

        const newDeferUsage = getDeferUsage(
          context,
          fragmentVariableValues,
          selection,
          deferUsage,
        );

        let fragmentDeferUsage = newDeferUsage ?? deferUsage;
        let visitedDeferSet = visitedFragmentNames.get(fragName);
        if (!visitedDeferSet) {
          visitedDeferSet = new Set();
          visitedFragmentNames.set(fragName, visitedDeferSet);
        }

        if (visitedDeferSet.has(null)) {
          continue;
        }
        if (
          fragmentDeferUsage &&
          visitedDeferSet.size >=
            Math.min(
              MAX_DEFERRED_VISITS_PER_FRAGMENT,
              maxGroupsPerField ?? Infinity,
            ) &&
          !visitedDeferSet.has(fragmentDeferUsage.directiveNode)
        ) {
          context.inlineNewDefers = true;
        }
        if (context.inlineNewDefers) {
          fragmentDeferUsage = parentField?.deferUsage;
        }
        if (
          fragmentDeferUsage &&
          visitedDeferSet.has(fragmentDeferUsage.directiveNode)
        ) {
          continue;
        }
        if (newDeferUsage && fragmentDeferUsage === newDeferUsage) {
          newDeferUsages.push(newDeferUsage);
        }

        visitedDeferSet.add(fragmentDeferUsage?.directiveNode ?? null);

        const fragmentVariableSignatures = fragment.variableSignatures;
        let newFragmentVariableValues: FragmentVariableValues | undefined;
        if (fragmentVariableSignatures) {
          newFragmentVariableValues = getFragmentVariableValues(
            selection,
            fragmentVariableSignatures,
            variableValues,
            fragmentVariableValues,
            hideSuggestions,
            suggestionBudget,
          );
        }

        recurse(
          context,
          fragment.definition.selectionSet,
          groupedFieldSet,
          newDeferUsages,
          fragmentDeferUsage,
          newFragmentVariableValues,
          recurse,
          parentField,
        );
        break;
      }
    }
  }
}

// New groups have not been announced yet. If a field exceeds its group limit
// or a fragment exceeds its visit limit, deliver all selections at this position
// under their inherited defers.
// Collections for child objects make their own decisions.
function finishDeferUsages(
  fields: AccumulatorMap<string, FieldDetails>,
  newDeferUsages: Array<DeferUsage>,
  inlineNewDefers: boolean = false,
): Array<DeferUsage> {
  if (
    newDeferUsages.length === 0 ||
    (!inlineNewDefers && !hasExcessGroups(fields))
  ) {
    return newDeferUsages;
  }

  // A defer and its parent can both be new at this object. Inlining both
  // moves their fields to the nearest ancestor from before this collection,
  // if any. Parents come first, so we find that ancestor once per defer
  // instead of walking the same chain for every field.
  const oldParentByUsage = new Map<DeferUsage, DeferUsage | undefined>();
  for (const usage of newDeferUsages) {
    const parent = usage.parentDeferUsage;
    oldParentByUsage.set(
      usage,
      parent && oldParentByUsage.has(parent)
        ? oldParentByUsage.get(parent)
        : parent,
    );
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

function hasExcessGroups(fields: GroupedFieldSet): boolean {
  for (const group of fields.values()) {
    const maxGroups =
      group[0].maxGroupsPerField ?? DEFAULT_MAX_GROUPS_PER_FIELD;
    if (
      group.length > maxGroups &&
      countDeferGroups(group, maxGroups) > maxGroups
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Counts distinct groups until the limit is exceeded.
 * @internal
 */
export function countDeferGroups(
  fields: FieldDetailsList,
  limit: number = Infinity,
): number {
  const usages = new Set<DeferUsage | undefined>();
  for (const { deferUsage } of fields) {
    usages.add(deferUsage);
    if (usages.size > limit) {
      break;
    }
  }
  return usages.size;
}

/**
 * Returns an object containing the `@defer` arguments if a field should be
 * deferred based on the experimental flag, defer directive present and
 * not disabled by the "if" argument.
 *
 * @internal
 */
function getDeferUsage(
  context: CollectFieldsContext,
  fragmentVariableValues: FragmentVariableValues | undefined,
  node: FragmentSpreadNode | InlineFragmentNode,
  parentDeferUsage: DeferUsage | undefined,
): DeferUsage | undefined {
  // Subscription validation only needs the root fields. Other rules validate
  // directive arguments, which may not be valid for execution yet.
  if (context.forSubscriptionValidation) {
    return;
  }

  const directiveNode = node.directives?.find(
    (directive) => directive.name.value === GraphQLDeferDirective.name,
  );

  if (!directiveNode) {
    return;
  }

  const defer = getArgumentValues(
    GraphQLDeferDirective,
    directiveNode,
    context.variableValues,
    fragmentVariableValues,
  );

  if (defer.if === false || context.inlineNewDefers) {
    return;
  }

  // Skew binary gives us binary lifting's logarithmic ancestor lookup with
  // one jump per defer. If the parent's first two jumps have equal length,
  // merge them with the new parent edge. Otherwise use the parent edge alone.
  // Only the shortest length can repeat, so one merge suffices and building
  // all jumps takes linear time.
  // https://en.wikipedia.org/wiki/Skew_binary_number_system
  const parentJump = parentDeferUsage?.jump;
  const nextJump = parentJump?.jump;
  return {
    label: typeof defer.label === 'string' ? defer.label : undefined,
    directiveNode,
    parentDeferUsage,
    depth: (parentDeferUsage?.depth ?? 0) + 1,
    jump:
      parentDeferUsage &&
      parentJump &&
      nextJump &&
      parentDeferUsage.depth - parentJump.depth ===
        parentJump.depth - nextJump.depth
        ? nextJump
        : parentDeferUsage,
  };
}

/**
 * Determines if a field should be included based on the `@include` and `@skip`
 * directives, where `@skip` has higher precedence than `@include`.
 *
 * @internal
 */
function shouldIncludeNode(
  context: CollectFieldsContext,
  node: FragmentSpreadNode | FieldNode | InlineFragmentNode,
  variableValues: VariableValues,
  fragmentVariableValues: FragmentVariableValues | undefined,
): boolean {
  const skipDirectiveNode = node.directives?.find(
    (directive) => directive.name.value === GraphQLSkipDirective.name,
  );
  if (skipDirectiveNode && context.forSubscriptionValidation) {
    context.forbiddenDirectiveInstances.push(skipDirectiveNode);
    return false;
  }
  const skip = skipDirectiveNode
    ? getArgumentValues(
        GraphQLSkipDirective,
        skipDirectiveNode,
        variableValues,
        fragmentVariableValues,
        context.hideSuggestions,
      )
    : undefined;
  if (skip?.if === true) {
    return false;
  }

  const includeDirectiveNode = node.directives?.find(
    (directive) => directive.name.value === GraphQLIncludeDirective.name,
  );
  if (includeDirectiveNode && context.forSubscriptionValidation) {
    context.forbiddenDirectiveInstances.push(includeDirectiveNode);
    return false;
  }
  const include = includeDirectiveNode
    ? getArgumentValues(
        GraphQLIncludeDirective,
        includeDirectiveNode,
        variableValues,
        fragmentVariableValues,
        context.hideSuggestions,
      )
    : undefined;
  if (include?.if === false) {
    return false;
  }
  return true;
}

/**
 * Determines if a fragment is applicable to the given type.
 *
 * @internal
 */
function doesFragmentConditionMatch(
  schema: GraphQLSchema,
  fragment: FragmentDefinitionNode | InlineFragmentNode,
  type: GraphQLObjectType,
): boolean {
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

/**
 * Implements the logic to compute the key of a given field's entry
 *
 * @internal
 */
function getFieldEntryKey(node: FieldNode): string {
  return node.alias ? node.alias.value : node.name.value;
}
