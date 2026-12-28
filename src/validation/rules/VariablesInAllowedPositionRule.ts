/** @category Validation Rules */

import { truncateString } from '../../jsutils/inspect.ts';
import type { Maybe } from '../../jsutils/Maybe.ts';

import { GraphQLError } from '../../error/GraphQLError.ts';

import type { ValueNode, VariableDefinitionNode } from '../../language/ast.ts';
import { Kind } from '../../language/kinds.ts';
import type { ASTVisitor } from '../../language/visitor.ts';

import type { GraphQLType } from '../../type/definition.ts';
import {
  getNamedType,
  isInputObjectType,
  isNonNullType,
  isNullableType,
} from '../../type/definition.ts';
import type { GraphQLSchema } from '../../type/schema.ts';

import { isTypeSubTypeOf } from '../../utilities/typeComparators.ts';
import { typeFromAST } from '../../utilities/typeFromAST.ts';

import type { ValidationContext, VariableUsage } from '../ValidationContext.ts';

/**
 * Variables in allowed position
 *
 * Variable usages must be compatible with the arguments they are passed to.
 *
 * See https://spec.graphql.org/draft/#sec-All-Variable-Usages-are-Allowed
 * @param context - The validation context used while checking the document.
 * @returns A visitor that reports validation errors for this rule.
 * @example
 * ```ts
 * import { buildSchema, parse, validate } from 'graphql';
 * import { VariablesInAllowedPositionRule } from 'graphql/validation';
 *
 * const schema = buildSchema(`
 *   type Query {
 *     field(arg: ID!): String
 *   }
 * `);
 *
 * const invalidDocument = parse(`
 *   query ($id: String) { field(arg: $id) }
 * `);
 * const invalidErrors = validate(schema, invalidDocument, [
 *   VariablesInAllowedPositionRule,
 * ]);
 *
 * invalidErrors.length; // => 1
 *
 * const validDocument = parse(`
 *   query ($id: ID!) { field(arg: $id) }
 * `);
 * const validErrors = validate(schema, validDocument, [
 *   VariablesInAllowedPositionRule,
 * ]); // => []
 * ```
 */
export function VariablesInAllowedPositionRule(
  context: ValidationContext,
): ASTVisitor {
  const { definitions } = context.getDocument();
  let hasFragmentVariables: boolean | undefined;

  return {
    OperationDefinition: {
      leave(operation) {
        const variableDefinitions = operation.variableDefinitions ?? [];
        if (variableDefinitions.length === 0) {
          hasFragmentVariables ??= definitions.some(
            (definition) =>
              definition.kind === Kind.FRAGMENT_DEFINITION &&
              (definition.variableDefinitions?.length ?? 0) > 0,
          );
          if (!hasFragmentVariables) {
            return;
          }
        }

        const varDefMap = new Map<string, VariableDefinitionNode>();
        for (const varDef of variableDefinitions) {
          varDefMap.set(varDef.variable.name.value, varDef);
        }

        const usages = context.getRecursiveVariableUsages(operation);

        for (const usage of usages) {
          const { node, type, fragmentVariableDefinition } = usage;
          const varName = node.name.value;

          const varDef = fragmentVariableDefinition ?? varDefMap.get(varName);
          if (varDef && type) {
            // A var type is allowed if it is the same or more strict (e.g. is
            // a subtype of) than the expected type. It can be more strict if
            // the variable type is non-null when the expected type is nullable.
            // If both are list types, the variable item type can be more strict
            // than the expected item type (contravariant).
            const schema = context.getSchema();
            const varType = typeFromAST(schema, varDef.type);
            if (
              varType &&
              !allowedVariableUsage(
                schema,
                varType,
                varDef.defaultValue,
                type,
                usage.defaultValue,
              )
            ) {
              context.reportError(
                new GraphQLError(
                  `Variable "$${truncateString(varName)}" of type "${varType}" used in position expecting type "${type}".`,
                  { nodes: [varDef, node] },
                ),
              );
            }

            if (isOneOfFieldPosition(usage) && isNullableType(varType)) {
              context.reportError(
                new GraphQLError(
                  `Variable "$${truncateString(varName)}" is of type "${varType}" but must be non-nullable to be used for OneOf Input Object "${getNamedType(usage.parentType)}".`,
                  { nodes: [varDef, node] },
                ),
              );
            }
          }
        }
      },
    },
  };
}

/**
 * Returns true if the variable is allowed in the location it was found,
 * including considering if default values exist for either the variable
 * or the location at which it is located.
 *
 * OneOf Input Object Type fields are considered separately above to
 * provide a more descriptive error message.
 *
 * @internal
 */
function allowedVariableUsage(
  schema: GraphQLSchema,
  varType: GraphQLType,
  varDefaultValue: Maybe<ValueNode>,
  locationType: GraphQLType,
  locationDefaultValue: unknown,
): boolean {
  if (isNonNullType(locationType) && !isNonNullType(varType)) {
    const hasNonNullVariableDefaultValue =
      varDefaultValue != null && varDefaultValue.kind !== Kind.NULL;
    const hasLocationDefaultValue = locationDefaultValue !== undefined;
    if (!hasNonNullVariableDefaultValue && !hasLocationDefaultValue) {
      return false;
    }
    const nullableLocationType = locationType.ofType;
    return isTypeSubTypeOf(schema, varType, nullableLocationType);
  }
  return isTypeSubTypeOf(schema, varType, locationType);
}

function isOneOfFieldPosition(usage: VariableUsage): boolean {
  const parentNamedType = getNamedType(usage.parentType);
  return (
    usage.isObjectField &&
    isInputObjectType(parentNamedType) &&
    parentNamedType.isOneOf
  );
}
