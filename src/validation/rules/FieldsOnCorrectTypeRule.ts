/** @category Validation Rules */

import { didYouMean } from '../../jsutils/didYouMean.ts';
import { enumerableKeys } from '../../jsutils/enumerableKeys.ts';
import { naturalCompare } from '../../jsutils/naturalCompare.ts';
import type { SuggestionBudget } from '../../jsutils/suggestionList.ts';
import {
  suggestionList,
  withSuggestionBudget,
} from '../../jsutils/suggestionList.ts';

import { GraphQLError } from '../../error/GraphQLError.ts';

import type { FieldNode } from '../../language/ast.ts';
import type { ASTVisitor } from '../../language/visitor.ts';

import type {
  GraphQLInterfaceType,
  GraphQLObjectType,
  GraphQLOutputType,
} from '../../type/definition.ts';
import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
} from '../../type/definition.ts';
import type { GraphQLSchema } from '../../type/schema.ts';

import type { ValidationContext } from '../ValidationContext.ts';

/**
 * Fields on correct type
 *
 * A GraphQL document is only valid if all fields selected are defined by the
 * parent type, or are an allowed meta field such as __typename.
 *
 * See https://spec.graphql.org/draft/#sec-Field-Selections
 * @param context - The validation context used while checking the document.
 * @returns A visitor that reports validation errors for this rule.
 * @example
 * ```ts
 * import { buildSchema, parse, validate } from 'graphql';
 * import { FieldsOnCorrectTypeRule } from 'graphql/validation';
 *
 * const schema = buildSchema(`
 *   type Query {
 *     name: String
 *   }
 * `);
 *
 * const invalidDocument = parse(`
 *   { missing }
 * `);
 * const invalidErrors = validate(schema, invalidDocument, [
 *   FieldsOnCorrectTypeRule,
 * ]);
 *
 * invalidErrors.length; // => 1
 *
 * const validDocument = parse(`
 *   { name }
 * `);
 * const validErrors = validate(schema, validDocument, [FieldsOnCorrectTypeRule]); // => []
 * ```
 */
export function FieldsOnCorrectTypeRule(
  context: ValidationContext,
): ASTVisitor {
  return {
    Field(node: FieldNode) {
      const type = context.getParentType();
      if (type) {
        const fieldDef = context.getFieldDef();
        if (!fieldDef) {
          // This field doesn't exist, lets look for suggestions.
          const schema = context.getSchema();
          const fieldName = node.name.value;

          const suggestion = context.hideSuggestions
            ? ''
            : getFieldSuggestion(
                schema,
                type,
                fieldName,
                context.suggestionBudget,
              );

          // Report an error, including helpful suggestions.
          context.reportError(
            new GraphQLError(
              `Cannot query field "${fieldName}" on type "${type}".` +
                suggestion,
              { nodes: node },
            ),
          );
        }
      }
    },
  };
}

function getFieldSuggestion(
  schema: GraphQLSchema,
  type: GraphQLOutputType,
  fieldName: string,
  budget: SuggestionBudget,
): string {
  const suggestedTypes = withSuggestionBudget(budget, () =>
    getSuggestedTypeNames(schema, type, fieldName, budget),
  );
  if (suggestedTypes.length > 0) {
    return didYouMean('to use an inline fragment on', suggestedTypes);
  }
  return budget.exhausted
    ? ''
    : didYouMean(getSuggestedFieldNames(type, fieldName, budget));
}

/**
 * Go through all of the implementations of type, as well as the interfaces that
 * they implement. If any of those types include the provided field, suggest them,
 * sorted by how often the type is referenced.
 *
 * @internal
 */
function getSuggestedTypeNames(
  schema: GraphQLSchema,
  type: GraphQLOutputType,
  fieldName: string,
  budget: SuggestionBudget,
): Array<string> {
  if (!isAbstractType(type)) {
    // Must be an Object type, which does not have possible fields.
    return [];
  }

  const suggestedTypes = new Set<GraphQLObjectType | GraphQLInterfaceType>();
  const usageCount = Object.create(null);
  budget.spend(1 + fieldName.length);
  for (const possibleType of schema.getPossibleTypes(type)) {
    budget.spend(1 + possibleType.name.length);
    if (possibleType.getFields()[fieldName] == null) {
      continue;
    }

    // This object type defines this field.
    suggestedTypes.add(possibleType);
    usageCount[possibleType.name] = 1;

    for (const possibleInterface of possibleType.getInterfaces()) {
      budget.spend(1 + possibleInterface.name.length);
      if (possibleInterface.getFields()[fieldName] == null) {
        continue;
      }

      // This interface type defines this field.
      suggestedTypes.add(possibleInterface);
      usageCount[possibleInterface.name] =
        (usageCount[possibleInterface.name] ?? 0) + 1;
    }
  }

  return [...suggestedTypes]
    .sort((typeA, typeB) => {
      budget.spend(1 + typeA.name.length + typeB.name.length);
      // Suggest both interface and object types based on how common they are.
      const usageCountDiff = usageCount[typeB.name] - usageCount[typeA.name];
      if (usageCountDiff !== 0) {
        return usageCountDiff;
      }

      // Suggest super types first followed by subtypes
      if (isInterfaceType(typeA) && schema.isSubType(typeA, typeB)) {
        return -1;
      }
      if (isInterfaceType(typeB) && schema.isSubType(typeB, typeA)) {
        return 1;
      }

      return naturalCompare(typeA.name, typeB.name);
    })
    .map((x) => x.name);
}

/**
 * For the field name provided, determine if there are any similar field names
 * that may be the result of a typo.
 *
 * @internal
 */
function getSuggestedFieldNames(
  type: GraphQLOutputType,
  fieldName: string,
  budget: SuggestionBudget,
): Array<string> {
  if (isObjectType(type) || isInterfaceType(type)) {
    const possibleFieldNames = enumerableKeys(type.getFields());
    return suggestionList(fieldName, possibleFieldNames, budget);
  }
  // Otherwise, must be a Union type, which does not define fields.
  return [];
}
