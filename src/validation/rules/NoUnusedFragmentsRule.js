import { GraphQLError } from '../../error/GraphQLError';

import type { ASTVisitor } from '../../language/visitor';

import type { ASTValidationContext } from '../ValidationContext';

/**
 * No unused fragments
 *
 * A GraphQL document is only valid if all fragment definitions are spread
 * within operations, or spread within other fragments spread within operations.
 */
export function NoUnusedFragmentsRule(
  context: ASTValidationContext,
): ASTVisitor {
  const fragmentDefs = [];

  return {
    FragmentDefinition(node) {
      fragmentDefs.push(node);
      return false;
    },
    Document: {
      leave() {
        if (fragmentDefs.length === 0) {
          return;
        }
        const usedFragments = context.getRecursivelyReferencedFragmentsForOperations();
        // Each reachable definition appears only once.
        if (usedFragments.length === fragmentDefs.length) {
          return;
        }
        const usedNames = new Set(
          usedFragments.map((fragment) => fragment.name.value),
        );
        for (const fragmentDef of fragmentDefs) {
          const fragName = fragmentDef.name.value;
          if (!usedNames.has(fragName)) {
            context.reportError(
              new GraphQLError(
                `Fragment "${fragName}" is never used.`,
                fragmentDef,
              ),
            );
          }
        }
      },
    },
  };
}
