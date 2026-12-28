import addToMap from '../jsutils/addToMap';
import memoize1 from '../jsutils/memoize1';

import type {
  FragmentDefinitionNode,
  FragmentSpreadNode,
} from '../language/ast';
import { Kind } from '../language/kinds';

import type { ASTValidationContext } from './ValidationContext';

type FragmentVisit = {|
  fragment: FragmentDefinitionNode,
  spreads: $ReadOnlyArray<FragmentSpreadNode>,
  index: number,
  parent: FragmentVisit | void,
|};

type FragmentCycle = {|
  spread: FragmentSpreadNode,
  via: $ReadOnlyArray<FragmentSpreadNode>,
  truncated: boolean,
|};

type FragmentGraph = {|
  /** Each acyclic fragment follows its dependencies. */
  dependencyOrder: $ReadOnlySet<FragmentDefinitionNode>,
  cyclesByRoot: $ReadOnlyMap<
    FragmentDefinitionNode,
    $ReadOnlyArray<FragmentCycle>,
  >,
|};

const MAX_CYCLE_NODES = 10;

/**
 * Start each traversal from the next unvisited fragment in document order.
 * Keep a bounded path for each cycle reported by NoFragmentCyclesRule.
 * @internal
 */
export const getFragmentGraph: (
  context: ASTValidationContext,
) => FragmentGraph = memoize1((context) => {
  const finished: Set<FragmentDefinitionNode> = new Set();
  const cyclesByRoot: Map<
    FragmentDefinitionNode,
    Array<FragmentCycle>,
  > = new Map();
  const active: Map<FragmentDefinitionNode, number> = new Map();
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
    let visit: FragmentVisit | void = enter(root);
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

      // Reserve the last location for the spread that closes the cycle.
      const end = start + MAX_CYCLE_NODES - 1;
      addToMap(cyclesByRoot, root, {
        spread,
        via: spreadPath.slice(start, end),
        truncated: spreadPath.length > end,
      });
    }
  }
  return { dependencyOrder: finished, cyclesByRoot };
});
