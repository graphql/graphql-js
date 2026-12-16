import { truncateString } from '../../jsutils/inspect';

import { GraphQLError } from '../../error/GraphQLError';

import type { ASTVisitor } from '../../language/visitor';

import { getFragmentGraph } from '../getFragmentGraph';
import type { ASTValidationContext } from '../ValidationContext';

export function NoFragmentCyclesRule(
  context: ASTValidationContext,
): ASTVisitor {
  return {
    OperationDefinition: () => false,
    FragmentDefinition(node) {
      const cycles = getFragmentGraph(context).cyclesByRoot.get(node);
      for (const { spread, via, truncated } of cycles ?? []) {
        const spreadName = truncateString(spread.name.value);
        const viaPath = via
          .map((s) => '"' + truncateString(s.name.value) + '"')
          .join(', ');
        context.reportError(
          new GraphQLError(
            `Cannot spread fragment "${spreadName}" within itself` +
              (viaPath !== '' ? ` via ${viaPath}` : '') +
              (truncated ? ', ...' : '.'),
            [...via, spread],
          ),
        );
      }
      return false;
    },
  };
}
