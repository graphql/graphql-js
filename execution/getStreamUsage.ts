import { invariant } from '../jsutils/invariant.ts';
import { memoize2 } from '../jsutils/memoize2.ts';
import { OperationTypeNode } from '../language/ast.ts';
import { GraphQLStreamDirective } from '../type/directives.ts';
import type { FieldDetailsList } from './collectFields.ts';
import type { ValidatedExecutionArgs } from './ExecutionArgs.ts';
import { getDirectiveValues } from './values.ts';
/** @internal */
export interface StreamUsage {
  label: string | undefined;
  initialCount: number;
  fieldDetailsList: FieldDetailsList;
}
/**
 * Returns an object containing info for streaming if a field should be
 * streamed based on the experimental flag, stream directive present and
 * not disabled by the "if" argument.
 *
 * @internal
 */
export function getStreamUsage(
  validatedExecutionArgs: ValidatedExecutionArgs,
  fieldDetailsList: FieldDetailsList,
): StreamUsage | undefined {
  const directives = fieldDetailsList[0].node.directives;
  if (directives === undefined || directives.length === 0) {
    return;
  }
  return (
    getCachedStreamUsage(validatedExecutionArgs, fieldDetailsList) ?? undefined
  );
}
// memoize2 uses undefined for a cache miss.
const getCachedStreamUsage = memoize2(readStreamUsage);
function readStreamUsage(
  validatedExecutionArgs: ValidatedExecutionArgs,
  fieldDetailsList: FieldDetailsList,
): StreamUsage | null {
  const { operation, variableValues } = validatedExecutionArgs;
  // validation only allows equivalent streams on multiple fields, so it is
  // safe to only check the first fieldNode for the stream directive
  const stream = getDirectiveValues(
    GraphQLStreamDirective,
    fieldDetailsList[0].node,
    variableValues,
    fieldDetailsList[0].fragmentVariableValues,
  );
  if (!stream || stream.if === false) {
    return null;
  }
  if (!(typeof stream.initialCount === 'number'))
    invariant(false, 'initialCount must be a number');
  if (!(stream.initialCount >= 0))
    invariant(false, 'initialCount must be a positive integer');
  if (!(operation.operation !== OperationTypeNode.SUBSCRIPTION))
    invariant(
      false,
      '`@stream` directive not supported on subscription operations. Disable `@stream` by setting the `if` argument to `false`.',
    );
  const streamedFieldDetailsList: FieldDetailsList = fieldDetailsList.map(
    (fieldDetails) => ({
      node: fieldDetails.node,
      deferUsage: undefined,
      fragmentVariableValues: fieldDetails.fragmentVariableValues,
    }),
  );
  return {
    initialCount: stream.initialCount,
    label: typeof stream.label === 'string' ? stream.label : undefined,
    fieldDetailsList: streamedFieldDetailsList,
  };
}
