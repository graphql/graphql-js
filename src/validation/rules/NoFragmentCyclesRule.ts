/** @category Validation Rules */

import { truncateString } from '../../jsutils/inspect.ts';

import { GraphQLError } from '../../error/GraphQLError.ts';

import type { ASTVisitor } from '../../language/visitor.ts';

import { getFragmentGraph } from '../getFragmentGraph.ts';
import type { ASTValidationContext } from '../ValidationContext.ts';

/**
 * No fragment cycles
 *
 * The graph of fragment spreads must not form any cycles including spreading itself.
 * Otherwise an operation could infinitely spread or infinitely execute on cycles in the underlying data.
 *
 * See https://spec.graphql.org/draft/#sec-Fragment-spreads-must-not-form-cycles
 * @param context - The validation context used while checking the document.
 * @returns A visitor that reports validation errors for this rule.
 * @example
 * ```ts
 * import { buildSchema, parse, validate } from 'graphql';
 * import { NoFragmentCyclesRule } from 'graphql/validation';
 *
 * const schema = buildSchema(`
 *   type Query {
 *     name: String
 *   }
 * `);
 *
 * const invalidDocument = parse(`
 *   fragment A on Query { ...B } fragment B on Query { ...A } query { ...A }
 * `);
 * const invalidErrors = validate(schema, invalidDocument, [NoFragmentCyclesRule]);
 *
 * invalidErrors.length; // => 1
 *
 * const validDocument = parse(`
 *   fragment A on Query { name } query { ...A }
 * `);
 * const validErrors = validate(schema, validDocument, [NoFragmentCyclesRule]); // => []
 * ```
 */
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
            { nodes: [...via, spread] },
          ),
        );
      }
      return false;
    },
  };
}
