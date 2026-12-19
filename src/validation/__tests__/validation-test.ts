import { expect } from 'chai';
import { describe, it } from 'mocha';

import { expectJSON } from '../../__testUtils__/expectJSON';

import { DEFAULT_SUGGESTION_BUDGET } from '../../jsutils/suggestionList';

import { GraphQLError } from '../../error/GraphQLError';

import type { DirectiveNode } from '../../language/ast';
import { parse } from '../../language/parser';

import { buildSchema } from '../../utilities/buildASTSchema';
import { TypeInfo } from '../../utilities/TypeInfo';

import { FieldsOnCorrectTypeRule } from '../rules/FieldsOnCorrectTypeRule';
import { KnownArgumentNamesRule } from '../rules/KnownArgumentNamesRule';
import { NoUnusedFragmentsRule } from '../rules/NoUnusedFragmentsRule';
import { NoUnusedVariablesRule } from '../rules/NoUnusedVariablesRule';
import { specifiedRules } from '../specifiedRules';
import { validate } from '../validate';
import type { ValidationContext } from '../ValidationContext';

import { testSchema, withRemainingFragmentWork } from './harness';

describe('Validate: Supports full validation', () => {
  it('shares the suggestion allowance across rules in one validation', () => {
    const schema = buildSchema('type Query { name(id: Int): String }');
    const doc = parse('{ nam name(i: 1) }');
    const rules = [FieldsOnCorrectTypeRule, KnownArgumentNamesRule];
    const errors = validate(schema, doc, [
      (context) => {
        context.suggestionBudget.spend(DEFAULT_SUGGESTION_BUDGET);
        return {};
      },
      ...rules,
    ]);
    expect(errors.map((err) => err.message)).to.deep.equal([
      'Cannot query field "nam" on type "Query".',
      'Unknown argument "i" on field "Query.name".',
    ]);
    const freshErrors = validate(schema, doc, rules);
    expect(
      freshErrors.every((err) => err.message.includes('Did you mean')),
    ).to.equal(true);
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
    expect(errors.map((error) => error.message)).to.deep.equal([
      'Earlier error.',
      'Validation aborted.',
    ]);
  });

  it('rejects invalid documents', () => {
    // @ts-expect-error (expects a DocumentNode as a second parameter)
    expect(() => validate(testSchema, null)).to.throw('Must provide document.');
  });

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

  it('Deprecated: validates using a custom TypeInfo', () => {
    // This TypeInfo will never return a valid field.
    const typeInfo = new TypeInfo(testSchema, null, () => null);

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

    const errors = validate(testSchema, doc, undefined, undefined, typeInfo);
    const errorMessages = errors.map((error) => error.message);

    expect(errorMessages).to.deep.equal([
      'Cannot query field "human" on type "QueryRoot". Did you mean "human"?',
      'Cannot query field "meowsVolume" on type "Cat". Did you mean "meowsVolume"?',
      'Cannot query field "barkVolume" on type "Dog". Did you mean "barkVolume"?',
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
      // The variable rule revisits the spread in Name.
      withRemainingFragmentWork(1),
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
