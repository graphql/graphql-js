import type { FragmentDefinitionNode, FragmentSpreadNode } from "../language/ast.mjs";
import type { ASTValidationContext } from "./ValidationContext.mjs";
interface FragmentCycle {
    spread: FragmentSpreadNode;
    via: ReadonlyArray<FragmentSpreadNode>;
    truncated: boolean;
}
interface FragmentGraph {
    /** Each acyclic fragment follows its dependencies. */
    readonly dependencyOrder: ReadonlySet<FragmentDefinitionNode>;
    readonly closingSpreads: ReadonlySet<FragmentSpreadNode>;
    readonly cyclesByRoot: ReadonlyMap<FragmentDefinitionNode, ReadonlyArray<FragmentCycle>>;
}
/**
 * Start each traversal from the next unvisited fragment in document order.
 * Keep a bounded path for each cycle reported by NoFragmentCyclesRule.
 * @internal
 */
export declare const getFragmentGraph: (context: ASTValidationContext) => FragmentGraph;
export {};
