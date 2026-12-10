import { expect } from 'chai';
import { describe, it } from 'mocha';

import { DEFAULT_SUGGESTION_BUDGET } from '../../jsutils/suggestionList';

import { GraphQLError } from '../../error/GraphQLError';

import { parse } from '../../language/parser';

import { TypeInfo } from '../../utilities/TypeInfo';
import { buildSchema } from '../../utilities/buildASTSchema';

import type { ValidationContext } from '../ValidationContext';
import { validationAbortedError } from '../validationAbortedError';
import { FieldsOnCorrectTypeRule } from '../rules/FieldsOnCorrectTypeRule';
import { KnownArgumentNamesRule } from '../rules/KnownArgumentNamesRule';
import { validate } from '../validate';

import { testSchema } from './harness';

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

  it('handles a rule abort without discarding previous errors', () => {
    const errors = validate(testSchema, parse('{ human { name } }'), [
      (context) => ({
        Document() {
          context.reportError(new GraphQLError('Earlier error.'));
          throw validationAbortedError;
        },
      }),
    ]);
    expect(errors.map((error) => error.message)).to.deep.equal([
      'Earlier error.',
      'Validation aborted.',
    ]);
  });

  it('rejects invalid documents', () => {
    // $FlowExpectedError[incompatible-call]
    expect(() => validate(testSchema, null)).to.throw('Must provide document.');
  });

  it('validates queries', () => {
    const doc = parse(`
      query {
        catOrDog {
          ... on Cat {
            furColor
          }
          ... on Dog {
            isHouseTrained
          }
        }
      }
    `);

    const errors = validate(testSchema, doc);
    expect(errors).to.deep.equal([]);
  });

  it('detects unknown fields', () => {
    const doc = parse(`
      {
        unknown
      }
    `);

    const errors = validate(testSchema, doc);
    expect(errors).to.deep.equal([
      {
        locations: [{ line: 3, column: 9 }],
        message: 'Cannot query field "unknown" on type "QueryRoot".',
      },
    ]);
  });

  // NOTE: experimental
  it('validates using a custom TypeInfo', () => {
    // This TypeInfo will never return a valid field.
    const typeInfo = new TypeInfo(testSchema, () => null);

    const doc = parse(`
      query {
        catOrDog {
          ... on Cat {
            furColor
          }
          ... on Dog {
            isHouseTrained
          }
        }
      }
    `);

    const errors = validate(testSchema, doc, undefined, typeInfo);
    const errorMessages = errors.map((err) => err.message);

    expect(errorMessages).to.deep.equal([
      'Cannot query field "catOrDog" on type "QueryRoot". Did you mean "catOrDog"?',
      'Cannot query field "furColor" on type "Cat". Did you mean "furColor"?',
      'Cannot query field "isHouseTrained" on type "Dog". Did you mean "isHouseTrained"?',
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
        Directive(node) {
          const directiveDef = context.getDirective();
          const error = new GraphQLError(
            'Reporting directive: ' + String(directiveDef),
            node,
          );
          context.reportError(error);
        },
      };
    }

    const errors = validate(schema, doc, [customRule]);
    expect(errors).to.deep.equal([
      {
        message: 'Reporting directive: @custom',
        locations: [{ line: 3, column: 14 }],
      },
    ]);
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

  function validateDocument(options: {| maxErrors?: number |}) {
    return validate(testSchema, doc, undefined, undefined, options);
  }

  function invalidFieldError(fieldName: string) {
    return {
      message: `Cannot query field "${fieldName}" on type "QueryRoot".`,
    };
  }

  it('when maxErrors is equal to number of errors', () => {
    const errors = validateDocument({ maxErrors: 3 });
    expect(errors).to.be.deep.equal([
      invalidFieldError('firstUnknownField'),
      invalidFieldError('secondUnknownField'),
      invalidFieldError('thirdUnknownField'),
    ]);
  });

  it('when maxErrors is less than number of errors', () => {
    const errors = validateDocument({ maxErrors: 2 });
    expect(errors).to.be.deep.equal([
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
      validate(testSchema, doc, [customRule], undefined, { maxErrors: 1 }),
    ).to.throw(/^Error from custom rule!$/);
  });
});
