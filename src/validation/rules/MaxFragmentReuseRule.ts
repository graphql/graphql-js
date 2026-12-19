/** @category Validation Rules */

import { memoize1 } from '../../jsutils/memoize1.ts';

import { GraphQLError } from '../../error/GraphQLError.ts';

import type {
  DirectiveNode,
  FragmentDefinitionNode,
  FragmentSpreadNode,
  ListValueNode,
  ObjectValueNode,
  SelectionSetNode,
  ValueNode,
} from '../../language/ast.ts';
import { Kind } from '../../language/kinds.ts';
import type { ASTVisitor } from '../../language/visitor.ts';

import {
  GraphQLDeferDirective,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
} from '../../type/directives.ts';

import { getFragmentGraph } from '../getFragmentGraph.ts';
import type { ValidationContext } from '../ValidationContext.ts';

/**
 * Limits the work of expanding named fragments in one operation.
 * The first use of each fragment is free. Reusing a fragment repeats its
 * nested spreads, even when the fields merge.
 *
 * Each selection and directive counts as one unit. Add one unit for each
 * argument to `@skip`, `@include` or `@defer` and for each value node in
 * field and fragment arguments.
 * @param context - The validation context used while checking the document.
 * @returns A visitor that reports each operation exceeding the limit.
 * @example
 * ```ts
 * import { buildSchema, MaxFragmentReuseRule, parse, validate } from 'graphql';
 *
 * const schema = buildSchema('type Query { name: String }');
 * const document = parse(`
 *   { ...Name ...Name }
 *   fragment Name on Query { name }
 * `);
 * const errors = validate(schema, document, [MaxFragmentReuseRule], {
 *   maxFragmentReuseWork: 0,
 * });
 * errors[0].message; // => 'Maximum fragment reuse exceeded'
 * ```
 */
export function MaxFragmentReuseRule(context: ValidationContext): ASTVisitor {
  const limit = context.maxFragmentReuseWork;
  if (limit === Infinity) {
    return {};
  }

  const measure = memoize1(measureFragment);
  const firstUseWeight = memoize1(
    (fragments: ReadonlyArray<FragmentDefinitionNode>) => {
      context.spendFragmentWork(fragments);
      let weight = 0;
      for (const fragment of fragments) {
        weight += measure(fragment.selectionSet);
      }
      return weight;
    },
  );
  let expandedWeights: Map<FragmentDefinitionNode, number> | undefined;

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

      // Subtract each reachable fragment body once, regardless of spread count.
      const fragments = context.getRecursivelyReferencedFragments(operation);
      if (expanded - firstUseWeight(fragments) > limit) {
        context.reportError(
          new GraphQLError('Maximum fragment reuse exceeded', {
            nodes: operation,
          }),
        );
      }
    },
  };

  function getExpandedWeights(): Map<FragmentDefinitionNode, number> {
    const weights = new Map<FragmentDefinitionNode, number>();
    for (const fragment of getFragmentGraph(context).dependencyOrder) {
      const body = fragment.selectionSet;
      const nested = sumSpreadWeights(
        context.getFragmentSpreads(body),
        weights,
      );
      if (nested !== undefined) {
        weights.set(fragment, measure(body) + nested);
      }
    }
    return weights;
  }

  function sumSpreadWeights(
    spreads: ReadonlyArray<FragmentSpreadNode>,
    weights: ReadonlyMap<FragmentDefinitionNode, number>,
  ): number | undefined {
    let total = 0;
    for (const spread of spreads) {
      const fragment = context.getFragment(spread.name.value);
      if (fragment) {
        const weight = weights.get(fragment);
        // A known dependency without a weight reaches a cycle.
        // NoFragmentCyclesRule reports it.
        if (weight === undefined) {
          return undefined;
        }
        total += weight;
      }
    }
    return total;
  }
}

type PendingNode = SelectionSetNode | ListValueNode | ObjectValueNode;

function measureFragment(set: SelectionSetNode): number {
  let weight = 0;
  const pending: Array<PendingNode> = [set];
  let node: PendingNode | undefined;
  while ((node = pending.pop())) {
    if (node.kind === Kind.SELECTION_SET) {
      weight += node.selections.length;
      for (const selection of node.selections) {
        const { directives } = selection;
        if (directives && directives.length > 0) {
          weight += measureDirectives(directives);
        }
        if (selection.kind !== Kind.FRAGMENT_SPREAD && selection.selectionSet) {
          pending.push(selection.selectionSet);
        }
        if (selection.kind !== Kind.INLINE_FRAGMENT && selection.arguments) {
          weight += selection.arguments.length;
          for (const arg of selection.arguments) {
            pushNonEmptyContainer(pending, arg.value);
          }
        }
      }
    } else if (node.kind === Kind.LIST) {
      weight += node.values.length;
      for (const value of node.values) {
        pushNonEmptyContainer(pending, value);
      }
    } else {
      weight += node.fields.length;
      for (const field of node.fields) {
        pushNonEmptyContainer(pending, field.value);
      }
    }
  }
  return weight;
}

function pushNonEmptyContainer(
  pending: Array<PendingNode>,
  value: ValueNode,
): void {
  if (
    (value.kind === Kind.LIST && value.values.length > 0) ||
    (value.kind === Kind.OBJECT && value.fields.length > 0)
  ) {
    pending.push(value);
  }
}

function measureDirectives(directives: ReadonlyArray<DirectiveNode>): number {
  let weight = directives.length;
  for (const { name, arguments: args } of directives) {
    if (
      args &&
      (name.value === GraphQLSkipDirective.name ||
        name.value === GraphQLIncludeDirective.name ||
        name.value === GraphQLDeferDirective.name)
    ) {
      weight += args.length;
    }
  }
  return weight;
}
