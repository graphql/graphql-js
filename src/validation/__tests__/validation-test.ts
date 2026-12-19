import { describe, it } from 'node:test';

import { expect } from 'chai';

import { expectJSON } from '../../__testUtils__/expectJSON.ts';

import { DEFAULT_SUGGESTION_BUDGET } from '../../jsutils/suggestionList.ts';

import { GraphQLError } from '../../error/GraphQLError.ts';

import type { DirectiveNode } from '../../language/ast.ts';
import { parse } from '../../language/parser.ts';

import { GraphQLEnumType } from '../../type/definition.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { FieldsOnCorrectTypeRule } from '../rules/FieldsOnCorrectTypeRule.ts';
import { KnownTypeNamesRule } from '../rules/KnownTypeNamesRule.ts';
import { NoUnusedFragmentsRule } from '../rules/NoUnusedFragmentsRule.ts';
import { NoUnusedVariablesRule } from '../rules/NoUnusedVariablesRule.ts';
import { VariablesInAllowedPositionRule } from '../rules/VariablesInAllowedPositionRule.ts';
import { specifiedRules } from '../specifiedRules.ts';
import { validate, validateSDL } from '../validate.ts';
import type { ValidationContext } from '../ValidationContext.ts';

import { testSchema, withRemainingFragmentWork } from './harness.ts';

describe('Validate: Supports full validation', () => {
  it('validates queries', () => {
    const doc = parse(`
      query {
        human {
          pets {
            ... on Cat {
              meowsVolume
            }
            ... on Dog {
              barkVolume
            }
          }
        }
      }
    `);

    const errors = validate(testSchema, doc);
    expectJSON(errors).toDeepEqual([]);
  });

  it('detects unknown fields', () => {
    const doc = parse(`
      {
        unknown
      }
    `);

    const errors = validate(testSchema, doc);
    expectJSON(errors).toDeepEqual([
      {
        locations: [{ line: 3, column: 9 }],
        message: 'Cannot query field "unknown" on type "QueryRoot".',
      },
    ]);
  });

  it('keeps previous errors when the fragment work limit is exceeded', () => {
    const errors = validate(testSchema, parse('{ human { name } }'), [
      withRemainingFragmentWork(0),
      (context) => ({
        Document({ definitions }) {
          context.spendFragmentWork(definitions);
          context.reportError(new GraphQLError('Earlier error.'));
          context.spendFragmentWork(definitions);
        },
      }),
    ]);
    expectJSON(errors).toDeepEqual([
      { message: 'Earlier error.' },
      { message: 'Validation aborted.' },
    ]);
  });

  it('validates using a custom rule', () => {
    const schema = buildSchema(`
      directive @custom(arg: String) on FIELD

      type Query {
        foo: String
      }
    `);

    const doc = parse(`
      query {
        name @custom
      }
    `);

    function customRule(context: ValidationContext) {
      return {
        Directive(node: DirectiveNode) {
          const directiveDef = context.getDirective();
          const error = new GraphQLError(
            'Reporting directive: ' + String(directiveDef),
            { nodes: node },
          );
          context.reportError(error);
        },
      };
    }

    const errors = validate(schema, doc, [customRule]);
    expectJSON(errors).toDeepEqual([
      {
        message: 'Reporting directive: @custom',
        locations: [{ line: 3, column: 14 }],
      },
    ]);
  });

  it('checks repeated operation spreads without spending fragment work', () => {
    const doc = parse(`
      query First { ...Card ...Card }
      query Second { ...Card }
      fragment Card on QueryRoot { __typename }
    `);
    const errors = validate(
      testSchema,
      doc,
      [withRemainingFragmentWork(0), ...specifiedRules],
      { maxFragmentReuseWork: Infinity },
    );
    expectJSON(errors).toDeepEqual([]);
  });

  it('skips a second walk when one operation reaches every fragment', () => {
    const doc = parse(`
      query Q($v: Boolean!) { ...Card @include(if: $v) }
      fragment Card on QueryRoot { ...Name }
      fragment Name on QueryRoot { __typename }
    `);
    const errors = validate(testSchema, doc, [
      NoUnusedVariablesRule,
      (context) =>
        // eslint-disable-next-line new-cap
        NoUnusedFragmentsRule(
          Object.assign(Object.create(context), {
            getFragment(name: string) {
              throw new Error(`Already looked up fragment "${name}".`);
            },
          }),
        ),
    ]);
    expectJSON(errors).toDeepEqual([]);
  });

  it('finds unused fragments across disjoint operations', () => {
    const doc = parse(`
      query First { ...A }
      query Plain { __typename }
      query Second { ...B }
      fragment A on QueryRoot { ...Name }
      fragment B on QueryRoot { ...Age }
      fragment Name on QueryRoot { __typename }
      fragment Age on QueryRoot { __typename }
      fragment Unused on QueryRoot { __typename }
    `);
    const errors = validate(testSchema, doc, [
      withRemainingFragmentWork(0),
      ...specifiedRules,
    ]);
    expectJSON(errors).toDeepEqual([
      {
        message: 'Fragment "Unused" is never used.',
        locations: [{ line: 9, column: 7 }],
      },
    ]);
  });

  it('checks unused fragments independently of variable checks', () => {
    const doc = parse(`
      query First { ...Card }
      query Second($v: Boolean!) { ...Name @include(if: $v) }
      fragment Card on QueryRoot { ...Name ...Age }
      fragment Name on QueryRoot { ...Details }
      fragment Details on QueryRoot { __typename }
      fragment Age on QueryRoot { __typename }
    `);
    const errors = validate(testSchema, doc, [
      withRemainingFragmentWork(0),
      NoUnusedVariablesRule,
      NoUnusedFragmentsRule,
    ]);
    expectJSON(errors).toDeepEqual([]);
  });

  it('charges once per distinct name when revisiting a fragment', () => {
    const doc = parse(`
      query First { ...Card }
      query Second { ...Card ...Other }
      fragment Card on QueryRoot { ...Name ...Name ...Age }
      fragment Age on QueryRoot { __typename }
      fragment Name on QueryRoot { __typename }
      fragment Other on QueryRoot { __typename }
    `);
    function check(units: number) {
      return validate(testSchema, doc, [
        withRemainingFragmentWork(units),
        ...specifiedRules,
      ]);
    }
    expectJSON(check(2)).toDeepEqual([]);
    expectJSON(check(1)).toDeepEqual([{ message: 'Validation aborted.' }]);
  });

  it('skips variable usage checks that require a definition', () => {
    const doc = parse(`
      query First { ...Card }
      query Second { ...Card ...Name }
      fragment Card on QueryRoot { ...Name }
      fragment Name on QueryRoot { __typename }
    `);
    const errors = validate(testSchema, doc, [
      withRemainingFragmentWork(0),
      NoUnusedVariablesRule,
      VariablesInAllowedPositionRule,
    ]);
    expectJSON(errors).toDeepEqual([]);
  });

  it('charges shared variable usages across different fragment groups', () => {
    const doc = parse(`
      query First($v: Boolean!) { ...A }
      query Second($v: Boolean!) { ...A ...B }
      query Third($v: Boolean!) { ...A }
      fragment A on QueryRoot { __typename @include(if: $v) }
      fragment B on QueryRoot { __typename }
    `);
    function check(units: number) {
      return validate(testSchema, doc, [
        withRemainingFragmentWork(units),
        (context) => ({
          OperationDefinition(operation) {
            context.getRecursiveVariableUsages(operation);
          },
        }),
      ]);
    }
    // Second scans A's usages again. Third reuses First's group.
    expectJSON(check(2)).toDeepEqual([]);
    expectJSON(check(1)).toDeepEqual([{ message: 'Validation aborted.' }]);
  });
});

describe('Validate: Limit maximum number of validation errors', () => {
  const query = `
    {
      firstUnknownField
      secondUnknownField
      thirdUnknownField
    }
  `;
  const doc = parse(query, { noLocation: true });

  function validateDocument(options: { maxErrors?: number }) {
    return validate(testSchema, doc, undefined, options);
  }

  function invalidFieldError(fieldName: string) {
    return {
      message: `Cannot query field "${fieldName}" on type "QueryRoot".`,
    };
  }

  it('when maxErrors is equal to number of errors', () => {
    const errors = validateDocument({ maxErrors: 3 });
    expectJSON(errors).toDeepEqual([
      invalidFieldError('firstUnknownField'),
      invalidFieldError('secondUnknownField'),
      invalidFieldError('thirdUnknownField'),
    ]);
  });

  it('when maxErrors is less than number of errors', () => {
    const errors = validateDocument({ maxErrors: 2 });
    expectJSON(errors).toDeepEqual([
      invalidFieldError('firstUnknownField'),
      invalidFieldError('secondUnknownField'),
      {
        message:
          'Too many validation errors, error limit reached. Validation aborted.',
      },
    ]);
  });

  it('passthrough exceptions from rules', () => {
    function customRule() {
      return {
        Field() {
          throw new Error('Error from custom rule!');
        },
      };
    }
    expect(() =>
      validate(testSchema, doc, [customRule], { maxErrors: 1 }),
    ).to.throw(/^Error from custom rule!$/);
  });
});

describe('Validate: Suggestion budget', () => {
  const schema = buildSchema('type Query { color: String }');
  const doc = parse('{ colors colors }', { noLocation: true });
  const message = 'Cannot query field "colors" on type "Query".';
  const withHint = message + ' Did you mean "color"?';

  it('shares the budget across validation errors', () => {
    const errors = validate(schema, doc, [
      (context) => ({
        Document() {
          // Leave enough work to suggest "color" once.
          context.suggestionBudget.spend(DEFAULT_SUGGESTION_BUDGET - 55);
        },
      }),
      FieldsOnCorrectTypeRule,
    ]);

    expectJSON(errors).toDeepEqual([{ message: withHint }, { message }]);
  });

  it('gives a nested validation its own budget', () => {
    const errors = validate(schema, doc, [
      (context) => ({
        Document() {
          context.suggestionBudget.spend(DEFAULT_SUGGESTION_BUDGET);
          const nested = validate(schema, doc, [FieldsOnCorrectTypeRule]);
          expectJSON(nested).toDeepEqual([
            { message: withHint },
            { message: withHint },
          ]);
        },
      }),
      FieldsOnCorrectTypeRule,
    ]);

    expectJSON(errors).toDeepEqual([{ message }, { message }]);
  });

  it('preserves standalone enum suggestions when validation hides suggestions', () => {
    const color = new GraphQLEnumType({ name: 'Color', values: { RED: {} } });

    expect(() =>
      validate(
        schema,
        doc,
        [
          () => ({
            Document() {
              color.coerceInputValue('REDD');
            },
          }),
        ],
        { hideSuggestions: true },
      ),
    ).to.throw('Did you mean the enum value "RED"?');
  });

  it('starts each SDL validation with a fresh budget', () => {
    const sdl = parse('type Color { value: Colors }', { noLocation: true });
    const errors = validateSDL(sdl, undefined, [
      (context) => ({
        Document() {
          context.suggestionBudget.spend(DEFAULT_SUGGESTION_BUDGET);
        },
      }),
      KnownTypeNamesRule,
    ]);

    expectJSON(errors).toDeepEqual([{ message: 'Unknown type "Colors".' }]);
    expectJSON(validateSDL(sdl)).toDeepEqual([
      { message: 'Unknown type "Colors". Did you mean "Color"?' },
    ]);
  });
});

describe('operation and variable definition descriptions', () => {
  it('validates operation with description and variable descriptions', () => {
    const schema = buildSchema(
      'type Query { field(a: Int, b: String): String }',
    );
    const query = `
        "Operation description"
        query myQuery(
          "Variable a description"
          $a: Int,
          """Variable b\nmultiline description"""
          $b: String
        ) {
          field(a: $a, b: $b)
        }
      `;
    const ast = parse(query);
    const errors = validate(schema, ast);
    expect(errors.length).to.equal(0);
  });
});
