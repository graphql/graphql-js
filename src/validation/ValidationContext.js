import memoize1 from '../jsutils/memoize1';
import { SuggestionBudget } from '../jsutils/suggestionList';
import { SetMap } from '../jsutils/SetMap';

import type { ObjMap } from '../jsutils/ObjMap';

import type { GraphQLError } from '../error/GraphQLError';

import type { ASTVisitor } from '../language/visitor';
import type {
  DocumentNode,
  OperationDefinitionNode,
  VariableNode,
  SelectionSetNode,
  FragmentSpreadNode,
  FragmentDefinitionNode,
} from '../language/ast';

import { Kind } from '../language/kinds';
import { visit } from '../language/visitor';

import type { GraphQLSchema } from '../type/schema';
import type { GraphQLDirective } from '../type/directives';
import type {
  GraphQLInputType,
  GraphQLOutputType,
  GraphQLCompositeType,
  GraphQLField,
  GraphQLArgument,
  GraphQLEnumValue,
} from '../type/definition';

import { TypeInfo, visitWithTypeInfo } from '../utilities/TypeInfo';

import { validationAbortedError } from './validationAbortedError';

type FragmentWorkItems = $ReadOnlyArray<mixed> | $ReadOnlySet<string>;
type NodeWithSelectionSet = OperationDefinitionNode | FragmentDefinitionNode;
type VariableUsage = {|
  +node: VariableNode,
  +type: ?GraphQLInputType,
  +defaultValue: ?mixed,
|};

/**
 * An instance of this class is passed as the "this" context to all validators,
 * allowing access to commonly useful contextual information from within a
 * validation rule.
 */
export class ASTValidationContext {
  suggestionBudget: SuggestionBudget;
  // This budget is shared across operations because validate() checks the whole document.
  _remainingFragmentWork: number;
  _visitedFragmentCollections: ?WeakSet<FragmentWorkItems>;
  _ast: DocumentNode;
  _onError: (err: GraphQLError) => void;
  _fragments: ?ObjMap<FragmentDefinitionNode>;
  _fragmentSpreads: Map<SelectionSetNode, Array<FragmentSpreadNode>>;
  _recursivelyReferencedFragments: ?SetMap<
    string,
    Array<FragmentDefinitionNode>,
  >;

  constructor(ast: DocumentNode, onError: (err: GraphQLError) => void) {
    this.suggestionBudget = new SuggestionBudget();
    this._remainingFragmentWork = 50_000;
    this._ast = ast;
    this._fragments = undefined;
    this._fragmentSpreads = new Map();
    this._onError = onError;
  }

  reportError(error: GraphQLError): void {
    this._onError(error);
  }

  getDocument(): DocumentNode {
    return this._ast;
  }

  getFragment(name: string): ?FragmentDefinitionNode {
    let fragments = this._fragments;
    if (!fragments) {
      this._fragments = fragments = this.getDocument().definitions.reduce(
        (frags, statement) => {
          if (statement.kind === Kind.FRAGMENT_DEFINITION) {
            frags[statement.name.value] = statement;
          }
          return frags;
        },
        Object.create(null),
      );
    }
    return fragments[name];
  }

  getFragmentSpreads(
    node: SelectionSetNode,
  ): $ReadOnlyArray<FragmentSpreadNode> {
    let spreads = this._fragmentSpreads.get(node);
    if (!spreads) {
      spreads = [];
      const setsToVisit: Array<SelectionSetNode> = [node];
      while (setsToVisit.length !== 0) {
        const set = setsToVisit.pop();
        for (const selection of set.selections) {
          if (selection.kind === Kind.FRAGMENT_SPREAD) {
            spreads.push(selection);
          } else if (selection.selectionSet) {
            setsToVisit.push(selection.selectionSet);
          }
        }
      }
      this._fragmentSpreads.set(node, spreads);
    }
    return spreads;
  }

  // TODO: In the next major version, accept multiple operations here and
  // remove getRecursivelyReferencedFragmentsForOperations.
  getRecursivelyReferencedFragments(
    operation: OperationDefinitionNode,
  ): $ReadOnlyArray<FragmentDefinitionNode> {
    const spreads = this.getFragmentSpreads(operation.selectionSet);
    return this._getReferencedFragments(getDirectFragmentNames(spreads), this);
  }

  getRecursivelyReferencedFragmentsForOperations(
    operations?: $ReadOnlyArray<OperationDefinitionNode>,
  ): $ReadOnlyArray<FragmentDefinitionNode> {
    const names: Set<string> = new Set();
    for (const node of operations ?? this.getDocument().definitions) {
      if (node.kind === Kind.OPERATION_DEFINITION) {
        addFragmentNames(names, this.getFragmentSpreads(node.selectionSet));
      }
    }
    // The whole document needs only one walk. Selected operations can
    // revisit the same fragments in different groups.
    return this._getReferencedFragments(names, operations ? this : undefined);
  }

  /** @internal */
  spendFragmentWork(items: FragmentWorkItems): void {
    const size = Array.isArray(items) ? items.length : items.size;
    if (size === 0) {
      return;
    }
    // The first walk of each collection is free across the document.
    const visited =
      this._visitedFragmentCollections ??
      (this._visitedFragmentCollections = new WeakSet());
    if (!visited.has(items)) {
      visited.add(items);
      return;
    }
    this._remainingFragmentWork -= size;
    if (this._remainingFragmentWork < 0) {
      throw validationAbortedError;
    }
  }

  _getReferencedFragments(
    fragmentNames: Set<string>,
    budget?: ASTValidationContext,
  ): $ReadOnlyArray<FragmentDefinitionNode> {
    const cache =
      this._recursivelyReferencedFragments ??
      (this._recursivelyReferencedFragments = new SetMap());
    const cached = cache.get(fragmentNames);
    if (cached) {
      return cached;
    }
    const fragments: Array<FragmentDefinitionNode> = [];
    const collectedNames = new Set(fragmentNames);
    // Set.forEach also visits names added while following nested spreads.
    collectedNames.forEach((fragName) => {
      const fragment = this.getFragment(fragName);
      if (!fragment) {
        return;
      }
      fragments.push(fragment);
      const spreads = this.getFragmentSpreads(fragment.selectionSet);
      addFragmentNames(collectedNames, spreads, budget);
    });
    cache.set(fragmentNames, fragments);
    return fragments;
  }
}

function addFragmentNames(
  names: Set<string>,
  spreads: $ReadOnlyArray<FragmentSpreadNode>,
  budget?: ASTValidationContext,
): void {
  if (spreads.length === 1) {
    budget?.spendFragmentWork(spreads);
    names.add(spreads[0].name.value);
  } else if (spreads.length > 1) {
    const direct = getDirectFragmentNames(spreads);
    budget?.spendFragmentWork(direct);
    direct.forEach((name) => names.add(name));
  }
}

// Reachability only depends on distinct names. The unused-fragment check
// and operations that share fragments can reuse them.
const getDirectFragmentNames = memoize1(
  (spreads: $ReadOnlyArray<FragmentSpreadNode>) => {
    const names: Set<string> = new Set();
    for (const { name } of spreads) {
      names.add(name.value);
    }
    return names;
  },
);

export type ASTValidationRule = (ASTValidationContext) => ASTVisitor;

export class SDLValidationContext extends ASTValidationContext {
  hideSuggestions: boolean;
  _schema: ?GraphQLSchema;

  constructor(
    ast: DocumentNode,
    schema: ?GraphQLSchema,
    onError: (err: GraphQLError) => void,
    hideSuggestions: boolean = false,
  ) {
    super(ast, onError);
    this.hideSuggestions = hideSuggestions;
    this._schema = schema;
  }

  getSchema(): ?GraphQLSchema {
    return this._schema;
  }
}

export type SDLValidationRule = (SDLValidationContext) => ASTVisitor;

export class ValidationContext extends ASTValidationContext {
  hideSuggestions: boolean;
  maxFragmentReuseWork: number;
  _schema: GraphQLSchema;
  _typeInfo: TypeInfo;
  _variableUsages: Map<NodeWithSelectionSet, $ReadOnlyArray<VariableUsage>>;
  _recursiveVariableUsages: Map<
    OperationDefinitionNode | $ReadOnlyArray<FragmentDefinitionNode>,
    $ReadOnlyArray<VariableUsage>,
  >;

  constructor(
    schema: GraphQLSchema,
    ast: DocumentNode,
    typeInfo: TypeInfo,
    onError: (err: GraphQLError) => void,
    hideSuggestions?: ?boolean,
    maxFragmentReuseWork?: number,
  ) {
    super(ast, onError);
    this.hideSuggestions = hideSuggestions ?? false;
    this.maxFragmentReuseWork = maxFragmentReuseWork ?? 50_000;
    this._schema = schema;
    this._typeInfo = typeInfo;
    this._variableUsages = new Map();
    this._recursiveVariableUsages = new Map();
  }

  getSchema(): GraphQLSchema {
    return this._schema;
  }

  getVariableUsages(node: NodeWithSelectionSet): $ReadOnlyArray<VariableUsage> {
    let usages = this._variableUsages.get(node);
    if (!usages) {
      const newUsages = [];
      const typeInfo = new TypeInfo(this._schema);
      visit(
        node,
        visitWithTypeInfo(typeInfo, {
          VariableDefinition: () => false,
          Variable(variable) {
            newUsages.push({
              node: variable,
              type: typeInfo.getInputType(),
              defaultValue: typeInfo.getDefaultValue(),
            });
          },
        }),
      );
      usages = newUsages;
      this._variableUsages.set(node, usages);
    }
    return usages;
  }

  getRecursiveVariableUsages(
    operation: OperationDefinitionNode,
  ): $ReadOnlyArray<VariableUsage> {
    let usages = this._recursiveVariableUsages.get(operation);
    if (!usages) {
      const fragments = this.getRecursivelyReferencedFragments(operation);
      let fragmentUsages = this._recursiveVariableUsages.get(fragments);
      if (!fragmentUsages) {
        this.spendFragmentWork(fragments);
        fragmentUsages = [];
        for (const frag of fragments) {
          const localUsages = this.getVariableUsages(frag);
          this.spendFragmentWork(localUsages);
          for (const usage of localUsages) {
            fragmentUsages.push(usage);
          }
        }
        this._recursiveVariableUsages.set(fragments, fragmentUsages);
      }
      this.spendFragmentWork(fragmentUsages);
      usages = this.getVariableUsages(operation).concat(fragmentUsages);
      this._recursiveVariableUsages.set(operation, usages);
    }
    return usages;
  }

  getType(): ?GraphQLOutputType {
    return this._typeInfo.getType();
  }

  getParentType(): ?GraphQLCompositeType {
    return this._typeInfo.getParentType();
  }

  getInputType(): ?GraphQLInputType {
    return this._typeInfo.getInputType();
  }

  getParentInputType(): ?GraphQLInputType {
    return this._typeInfo.getParentInputType();
  }

  getFieldDef(): ?GraphQLField<mixed, mixed> {
    return this._typeInfo.getFieldDef();
  }

  getDirective(): ?GraphQLDirective {
    return this._typeInfo.getDirective();
  }

  getArgument(): ?GraphQLArgument {
    return this._typeInfo.getArgument();
  }

  getEnumValue(): ?GraphQLEnumValue {
    return this._typeInfo.getEnumValue();
  }
}

export type ValidationRule = (ValidationContext) => ASTVisitor;
