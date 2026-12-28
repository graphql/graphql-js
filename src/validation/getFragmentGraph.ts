import { AccumulatorMap } from '../jsutils/AccumulatorMap.ts';
import { memoize1 } from '../jsutils/memoize1.ts';

import type {
  FragmentDefinitionNode,
  FragmentSpreadNode,
} from '../language/ast.ts';
import { Kind } from '../language/kinds.ts';

import type { ASTValidationContext } from './ValidationContext.ts';

interface FragmentVisit {
  fragment: FragmentDefinitionNode;
  spreads: ReadonlyArray<FragmentSpreadNode>;
  index: number;
  parent: FragmentVisit | undefined;
}

interface FragmentCycle {
  spread: FragmentSpreadNode;
  via: ReadonlyArray<FragmentSpreadNode>;
  truncated: boolean;
}

interface FragmentGraph {
  /** Each acyclic fragment follows its dependencies. */
  readonly dependencyOrder: ReadonlySet<FragmentDefinitionNode>;
  readonly closingSpreads: ReadonlySet<FragmentSpreadNode>;
  readonly cyclesByRoot: ReadonlyMap<
    FragmentDefinitionNode,
    ReadonlyArray<FragmentCycle>
  >;
}

const MAX_CYCLE_NODES = 10;

/**
 * Start each traversal from the next unvisited fragment in document order.
 * Keep a bounded path for each cycle reported by NoFragmentCyclesRule.
 * @internal
 */
export const getFragmentGraph: (
  context: ASTValidationContext,
) => FragmentGraph = memoize1((context) => {
  const finished = new Set<FragmentDefinitionNode>();
  const closingSpreads = new Set<FragmentSpreadNode>();
  const cyclesByRoot = new AccumulatorMap<
    FragmentDefinitionNode,
    FragmentCycle
  >();
  const active = new Map<FragmentDefinitionNode, number>();
  const spreadPath: Array<FragmentSpreadNode> = [];

  function enter(
    fragment: FragmentDefinitionNode,
    parent?: FragmentVisit,
  ): FragmentVisit {
    active.set(fragment, spreadPath.length);
    return {
      fragment,
      spreads: context.getFragmentSpreads(fragment.selectionSet),
      index: 0,
      parent,
    };
  }

  for (const root of context.getDocument().definitions) {
    if (root.kind !== Kind.FRAGMENT_DEFINITION || finished.has(root)) {
      continue;
    }
    let visit: FragmentVisit | undefined = enter(root);
    while (visit) {
      const spread = visit.spreads[visit.index++];
      if (spread === undefined) {
        active.delete(visit.fragment);
        finished.add(visit.fragment);
        visit = visit.parent;
        spreadPath.pop();
        continue;
      }
      const target = context.getFragment(spread.name.value);
      if (!target || finished.has(target)) {
        continue;
      }
      const start = active.get(target);
      if (start === undefined) {
        spreadPath.push(spread);
        visit = enter(target, visit);
        continue;
      }

      closingSpreads.add(spread);
      // Reserve the last location for the spread that closes the cycle.
      const end = start + MAX_CYCLE_NODES - 1;
      cyclesByRoot.add(root, {
        spread,
        via: spreadPath.slice(start, end),
        truncated: spreadPath.length > end,
      });
    }
  }
  return { dependencyOrder: finished, closingSpreads, cyclesByRoot };
});
