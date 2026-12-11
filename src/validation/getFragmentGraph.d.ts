import { FragmentDefinitionNode, FragmentSpreadNode } from '../language/ast';

import { ASTValidationContext } from './ValidationContext';

interface FragmentCycle {
  spread: FragmentSpreadNode;
  via: ReadonlyArray<FragmentSpreadNode>;
  truncated: boolean;
}

/** @internal */
export function getFragmentGraph(
  context: ASTValidationContext,
): {
  readonly dependencyOrder: ReadonlySet<FragmentDefinitionNode>;
  readonly cyclesByRoot: ReadonlyMap<
    FragmentDefinitionNode,
    ReadonlyArray<FragmentCycle>
  >;
};
