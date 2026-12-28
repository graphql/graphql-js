import { AccumulatorMap } from "../jsutils/AccumulatorMap.mjs";
import type { ObjMap, ReadOnlyObjMap } from "../jsutils/ObjMap.mjs";
import { SuggestionBudget } from "../jsutils/suggestionList.mjs";
import type { DirectiveNode, FieldNode, FragmentDefinitionNode, SelectionSetNode, ValueNode } from "../language/ast.mjs";
import type { GraphQLObjectType } from "../type/definition.mjs";
import type { GraphQLSchema } from "../type/schema.mjs";
import type { ValidatedExecutionArgs } from "./ExecutionArgs.mjs";
import type { GraphQLVariableSignature } from "./getVariableSignature.mjs";
import type { VariableValues } from "./values.mjs";
/**
 * Default maximum number of delivery groups per response key.
 * @internal
 */
export declare const DEFAULT_MAX_GROUPS_PER_FIELD = 100;
/** @internal */
export interface DeferUsage {
    directiveNode: DirectiveNode;
    label: string | undefined;
    parentDeferUsage: DeferUsage | undefined;
    depth: number;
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
export declare function collectFields(schema: GraphQLSchema, fragments: ObjMap<FragmentDetails>, variableValues: VariableValues, runtimeType: GraphQLObjectType, selectionSet: SelectionSetNode, hideSuggestions: boolean, forSubscriptionValidation?: boolean, visit?: typeof visitSelectionSets, suggestionBudget?: SuggestionBudget): {
    groupedFieldSet: GroupedFieldSet;
    newDeferUsages: ReadonlyArray<DeferUsage>;
    forbiddenDirectiveInstances: ReadonlyArray<DirectiveNode>;
};
/** @internal */
export type SubfieldCollector = (args: ValidatedExecutionArgs, returnType: GraphQLObjectType, fieldDetailsList: FieldDetailsList) => ReturnType<typeof collectSubfields>;
/** @internal */
export declare function createSubfieldCollector(suggestionBudget?: SuggestionBudget): SubfieldCollector;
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
export declare function collectSubfields(schema: GraphQLSchema, fragments: ObjMap<FragmentDetails>, variableValues: VariableValues, returnType: GraphQLObjectType, fieldDetailsList: FieldDetailsList, hideSuggestions: boolean, suggestionBudget?: SuggestionBudget): {
    groupedFieldSet: GroupedFieldSet;
    newDeferUsages: ReadonlyArray<DeferUsage>;
};
/** @internal */
export declare function visitSelectionSets(context: CollectFieldsContext, selectionSet: SelectionSetNode, groupedFieldSet: AccumulatorMap<string, FieldDetails>, newDeferUsages: Array<DeferUsage>, deferUsage?: DeferUsage, fragmentVariableValues?: FragmentVariableValues, recurse?: typeof visitSelectionSets, parentField?: FieldDetails): void;
/**
 * Counts distinct groups until the limit is exceeded.
 * @internal
 */
export declare function countDeferGroups(fields: FieldDetailsList, limit?: number): number;
export {};
