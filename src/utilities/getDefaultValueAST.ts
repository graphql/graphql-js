import type { ConstValueNode } from '../language/ast.ts';

import type { GraphQLArgument, GraphQLInputField } from '../type/definition.ts';

// eslint-disable-next-line import/no-deprecated
import { astFromValue } from './astFromValue.ts';
import { valueToLiteral } from './valueToLiteral.ts';

/** @internal */
export function getDefaultValueAST(
  argOrInputField: GraphQLArgument | GraphQLInputField,
): ConstValueNode | undefined {
  const { type, default: defaultInput, defaultValue } = argOrInputField;
  if (!defaultInput && defaultValue === undefined) {
    return;
  }

  let options: ErrorOptions | undefined;
  try {
    const literal = defaultInput
      ? (defaultInput.literal ?? valueToLiteral(defaultInput.value, type))
      : // eslint-disable-next-line import/no-deprecated
        astFromValue(defaultValue, type);
    if (literal != null) {
      return literal;
    }
  } catch (cause) {
    options = { cause };
  }

  throw new Error(
    `Cannot convert default value for "${argOrInputField}" to a literal of type "${type}".`,
    options,
  );
}
