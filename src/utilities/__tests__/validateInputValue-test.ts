import { describe, it } from 'node:test';

import { expect } from 'chai';

import { invariant } from '../../jsutils/invariant.ts';
import type { ReadOnlyObjMap } from '../../jsutils/ObjMap.ts';

import { Kind } from '../../language/kinds.ts';
import { Parser, parseValue } from '../../language/parser.ts';
import { TokenKind } from '../../language/tokenKind.ts';

import type { GraphQLInputType } from '../../type/definition.ts';
import {
  GraphQLEnumType,
  GraphQLInputObjectType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLScalarType,
} from '../../type/definition.ts';
import { GraphQLInt } from '../../type/scalars.ts';
import { GraphQLSchema } from '../../type/schema.ts';

import type { VariableValues } from '../../execution/values.ts';
import { getVariableValues } from '../../execution/values.ts';

import {
  validateInputLiteral,
  validateInputValue,
} from '../validateInputValue.ts';

describe('validateInputValue', () => {
  function test(
    inputValue: unknown,
    type: GraphQLInputType,
    expected: unknown,
    hideSuggestions = false,
  ) {
    const errors: any = [];
    validateInputValue(
      inputValue,
      type,
      (error, path) => {
        errors.push({ error: error.message, path });
      },
      hideSuggestions,
    );
    expect(errors).to.deep.equal(expected);
  }

  describe('for GraphQLNonNull', () => {
    const TestNonNull = new GraphQLNonNull(GraphQLInt);

    it('returns no error for non-null value', () => {
      test(1, TestNonNull, []);
    });

    it('returns an error for undefined value', () => {
      test(undefined, TestNonNull, [
        {
          error: 'Expected a value of non-null type "Int!" to be provided.',
          path: [],
        },
      ]);
    });

    it('returns an error for null value', () => {
      test(null, TestNonNull, [
        {
          error: 'Expected value of non-null type "Int!" not to be null.',
          path: [],
        },
      ]);
    });
  });

  describe('for GraphQLScalar', () => {
    const TestScalar = new GraphQLScalarType({
      name: 'TestScalar',
      parseValue(input: any) {
        invariant(typeof input === 'object' && input !== null);
        if (input.error != null) {
          throw new Error(input.error);
        }
        return input.value;
      },
    });

    it('returns no error for valid input', () => {
      test({ value: 1 }, TestScalar, []);
    });

    it('does not pass hideSuggestions to coerceInputValue', (t) => {
      const coerceInputValue = t.mock.method(TestScalar, 'coerceInputValue');
      const input = { value: 1 };

      test(input, TestScalar, [], true);
      expect(coerceInputValue.mock.calls[0].arguments).to.deep.equal([input]);
    });

    it('returns no error for null result', () => {
      test({ value: null }, TestScalar, []);
    });

    const Choice = new GraphQLInputObjectType({
      name: 'Choice',
      isOneOf: true,
      fields: { foo: { type: TestScalar }, bar: { type: TestScalar } },
    });

    it('rejects a null result for a OneOf field', () => {
      test({ foo: { value: null } }, Choice, [
        {
          error:
            'Within OneOf Input Object type "Choice", exactly one field must be specified, and the value for that field must be non-null.',
          path: ['foo'],
        },
      ]);
    });

    it('reports only the field count error when both fields coerce to null', () => {
      test({ foo: { value: null }, bar: { value: null } }, Choice, [
        {
          error:
            'Within OneOf Input Object type "Choice", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('returns no error for NaN result', () => {
      test({ value: NaN }, TestScalar, []);
    });

    it('returns an error for undefined result', () => {
      test({ value: undefined }, TestScalar, [
        {
          error:
            'Expected value of type "TestScalar", found: { value: undefined }.',
          path: [],
        },
      ]);
    });

    it('omits the error cause when coercion returns undefined', () => {
      const causes: Array<unknown> = [];
      validateInputValue({}, TestScalar, (error) => {
        causes.push(error.cause);
      });
      expect(causes).to.deep.equal([undefined]);
    });

    it('reports an error thrown by a scalar', () => {
      const inputValue = { error: 'Some error message.' };
      test(inputValue, TestScalar, [
        {
          error:
            'Expected value of type "TestScalar", but encountered error "Some error message."; found: { error: "Some error message." }.',
          path: [],
        },
      ]);
    });

    it('reports a thrown value that cannot be converted to a string', () => {
      const scalar = new GraphQLScalarType({
        name: 'TestScalar',
        parseValue() {
          throw Object.create(null);
        },
      });

      test(1, scalar, [
        { error: 'Expected value of type "TestScalar", found: 1.', path: [] },
      ]);
    });

    it('reports a string thrown by a scalar', () => {
      const TestThrowScalar = new GraphQLScalarType({
        name: 'TestScalar',
        parseValue() {
          // eslint-disable-next-line no-throw-literal, @typescript-eslint/only-throw-error
          throw 'Not an error object.';
        },
      });

      test({}, TestThrowScalar, [
        {
          error:
            'Expected value of type "TestScalar", but encountered error "Not an error object."; found: {}.',
          path: [],
        },
      ]);
    });
  });

  describe('for GraphQLEnum', () => {
    const TestEnum = new GraphQLEnumType({
      name: 'TestEnum',
      values: {
        FOO: { value: 'InternalFoo' },
        BAR: { value: 123456789 },
      },
    });

    it('returns no error for a known enum name', () => {
      test('FOO', TestEnum, []);

      test('BAR', TestEnum, []);
    });

    it('returns an error for unknown enum value', () => {
      test('UNKNOWN', TestEnum, [
        {
          error: 'Value "UNKNOWN" does not exist in "TestEnum" enum.',
          path: [],
        },
      ]);
    });

    it('returns an error for misspelled enum value', () => {
      test('foo', TestEnum, [
        {
          error:
            'Value "foo" does not exist in "TestEnum" enum. Did you mean the enum value "FOO"?',
          path: [],
        },
      ]);
    });

    it('returns an error for misspelled enum value (no suggestions)', () => {
      test(
        'foo',
        TestEnum,
        [
          {
            error: 'Value "foo" does not exist in "TestEnum" enum.',
            path: [],
          },
        ],
        true,
      );
    });

    it('returns an error for incorrect value type', () => {
      class Foo {
        toJSON() {
          return 'FOO';
        }
      }

      test(new Foo(), TestEnum, [
        {
          error:
            'Enum "TestEnum" cannot represent non-string value: FOO. Did you mean the enum value "FOO"?',
          path: [],
        },
      ]);

      test(
        new Foo(),
        TestEnum,
        [
          {
            error: 'Enum "TestEnum" cannot represent non-string value: FOO.',
            path: [],
          },
        ],
        true,
      );

      test(123, TestEnum, [
        {
          error: 'Enum "TestEnum" cannot represent non-string value: 123.',
          path: [],
        },
      ]);

      test({ field: 'value' }, TestEnum, [
        {
          error:
            'Enum "TestEnum" cannot represent non-string value: { field: "value" }.',
          path: [],
        },
      ]);
    });
  });

  describe('for GraphQLInputObject', () => {
    const TestInputObject: GraphQLInputObjectType = new GraphQLInputObjectType({
      name: 'TestInputObject',
      fields: () => ({
        foo: { type: new GraphQLNonNull(GraphQLInt) },
        bar: { type: GraphQLInt },
        nested: { type: TestInputObject },
      }),
    });

    it('returns no error for a valid input', () => {
      test({ foo: 123 }, TestInputObject, []);
    });

    it('returns an error for a non-object type', () => {
      test(123, TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" to be an object, found: 123.',
          path: [],
        },
      ]);
    });

    it('returns an error for an invalid field', () => {
      test({ foo: NaN }, TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: NaN',
          path: ['foo'],
        },
      ]);
    });

    it('returns multiple errors for multiple invalid fields', () => {
      test({ foo: 'abc', bar: 'def' }, TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: "abc"',
          path: ['foo'],
        },
        {
          error: 'Int cannot represent non-integer value: "def"',
          path: ['bar'],
        },
      ]);
    });

    it('returns error for a missing required field', () => {
      test({ bar: 123 }, TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" to include required field "foo", found: { bar: 123 }.',
          path: [],
        },
      ]);
    });

    it('returns error for an unknown field', () => {
      test({ foo: 123, unknownField: 123 }, TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "unknownField", found: { foo: 123, unknownField: 123 }.',
          path: [],
        },
      ]);
    });

    it('ignores unknown fields with undefined values', () => {
      test({ foo: 123, unknownField: undefined }, TestInputObject, []);
    });

    it('returns error when supplied with an array', () => {
      test([{ foo: 123 }, { bar: 456 }], TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" to be an object, found: [{ foo: 123 }, { bar: 456 }].',
          path: [],
        },
      ]);
    });

    it('returns error when a nested input object is supplied with an array', () => {
      test(
        { foo: 123, nested: [{ foo: 123 }, { bar: 456 }] },
        TestInputObject,
        [
          {
            error:
              'Expected value of type "TestInputObject" to be an object, found: [{ foo: 123 }, { bar: 456 }].',
            path: ['nested'],
          },
        ],
      );
    });

    it('returns error for a misspelled field', () => {
      test({ foo: 123, bart: 123 }, TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "bart". Did you mean "bar"? Found: { foo: 123, bart: 123 }.',
          path: [],
        },
      ]);
    });

    it('returns error for a misspelled field (no suggestions)', () => {
      test(
        { foo: 123, bart: 123 },
        TestInputObject,
        [
          {
            error:
              'Expected value of type "TestInputObject" not to include unknown field "bart", found: { foo: 123, bart: 123 }.',
            path: [],
          },
        ],
        true,
      );
    });
  });

  describe('for GraphQLInputObject with default value', () => {
    function makeTestInputObject(defaultValue: unknown) {
      return new GraphQLInputObjectType({
        name: 'TestInputObject',
        fields: {
          foo: {
            type: new GraphQLScalarType({ name: 'TestScalar' }),
            default: { value: defaultValue },
          },
        },
      });
    }

    it('no error for no errors for valid input value', () => {
      test({ foo: 5 }, makeTestInputObject(7), []);
    });

    it('no error for object with default value', () => {
      test({}, makeTestInputObject(7), []);
    });

    it('no error for null as value', () => {
      test({}, makeTestInputObject(null), []);
    });

    it('no error for NaN as value', () => {
      test({}, makeTestInputObject(NaN), []);
    });
  });

  describe('for GraphQLInputObject that isOneOf', () => {
    const TestInputObject = new GraphQLInputObjectType({
      name: 'TestInputObject',
      fields: {
        foo: { type: GraphQLInt },
        bar: { type: GraphQLInt },
      },
      isOneOf: true,
    });

    it('rejects a second OneOf field read from the prototype', () => {
      const input = Object.assign(Object.create({ bar: 2 }), { foo: 1 });
      test(input, TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('rejects a lone non-enumerable field', () => {
      const input = Object.defineProperty({}, 'foo', { value: 123 });
      test(input, TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('no error for a valid input', () => {
      test({ foo: 123 }, TestInputObject, []);
    });

    it('returns error if more than one field is specified', () => {
      test({ foo: 123, bar: null }, TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('reports only the field count error when the first field is null', () => {
      test({ foo: null, bar: 123 }, TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('does not count undefined keys as provided', () => {
      test({ foo: 123, bar: undefined }, TestInputObject, []);
    });

    it('returns error if the one field is null', () => {
      test({ bar: null }, TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: ['bar'],
        },
      ]);
    });

    it('returns error for an invalid field', () => {
      test({ foo: NaN }, TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: NaN',
          path: ['foo'],
        },
      ]);
    });

    it('returns multiple errors for multiple invalid fields', () => {
      test({ foo: 'abc', bar: 'def' }, TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: "abc"',
          path: ['foo'],
        },
        {
          error: 'Int cannot represent non-integer value: "def"',
          path: ['bar'],
        },
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('returns error for an unknown field', () => {
      test({ foo: 123, unknownField: 123 }, TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "unknownField", found: { foo: 123, unknownField: 123 }.',
          path: [],
        },
      ]);
    });

    it('returns error for a misspelled field', () => {
      test({ bart: 123 }, TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "bart". Did you mean "bar"? Found: { bart: 123 }.',
          path: [],
        },
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('returns error for a misspelled field (no suggestions)', () => {
      test(
        { bart: 123 },
        TestInputObject,
        [
          {
            error:
              'Expected value of type "TestInputObject" not to include unknown field "bart", found: { bart: 123 }.',
            path: [],
          },
          {
            error:
              'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
            path: [],
          },
        ],
        true,
      );
    });
  });

  describe('for GraphQLList', () => {
    const TestList = new GraphQLList(GraphQLInt);

    it('returns no error for a valid input', () => {
      test([1, 2, 3], TestList, []);
    });

    it('returns no error for a valid iterable input', () => {
      function* listGenerator() {
        yield 1;
        yield 2;
        yield 3;
      }

      test(listGenerator(), TestList, []);
    });

    it('returns an error for an invalid input', () => {
      test([1, 'b', true, 4], TestList, [
        {
          error: 'Int cannot represent non-integer value: "b"',
          path: [1],
        },
        {
          error: 'Int cannot represent non-integer value: true',
          path: [2],
        },
      ]);
    });

    it('returns an error for an invalid iterable input', () => {
      function* listGenerator() {
        yield 1;
        yield 'b';
        yield true;
        yield 4;
      }

      test(listGenerator(), TestList, [
        {
          error: 'Int cannot represent non-integer value: "b"',
          path: [1],
        },
        {
          error: 'Int cannot represent non-integer value: true',
          path: [2],
        },
      ]);
    });

    it('no error for a list for a non-list value', () => {
      test(42, TestList, []);
    });

    it('returns an error for a non-list invalid value', () => {
      test('INVALID', TestList, [
        {
          error: 'Int cannot represent non-integer value: "INVALID"',
          path: [],
        },
      ]);
    });

    it('no error for null for a null value', () => {
      test(null, TestList, []);
    });
  });

  describe('for nested GraphQLList', () => {
    const TestNestedList = new GraphQLList(new GraphQLList(GraphQLInt));

    it('no error for a valid input', () => {
      test([[1], [2, 3]], TestNestedList, []);
    });

    it('no error for a list for a non-list value', () => {
      test(42, TestNestedList, []);
    });

    it('no error for null for a null value', () => {
      test(null, TestNestedList, []);
    });

    it('no error for nested lists for nested non-list values', () => {
      test([1, 2, 3], TestNestedList, []);
    });

    it('no error for nested null for nested null values', () => {
      test([42, [null], null], TestNestedList, []);
    });
  });
});

describe('validateInputLiteral', () => {
  function test(
    inputValue: string,
    type: GraphQLInputType,
    expected: unknown,
    variableValues?: VariableValues,
    hideSuggestions = false,
  ) {
    const errors: any = [];
    validateInputLiteral(
      parseValue(inputValue),
      type,
      (error, path) => {
        errors.push({ error: error.message, path });
      },
      variableValues,
      undefined,
      hideSuggestions,
    );
    expect(errors).to.deep.equal(expected);
  }

  function testWithVariables(
    variableDefs: string,
    values: ReadOnlyObjMap<unknown>,
    inputValue: string,
    type: GraphQLInputType,
    expected: unknown,
  ) {
    const parser = new Parser(variableDefs);
    parser.expectToken(TokenKind.SOF);
    const variableValuesOrErrors = getVariableValues(
      new GraphQLSchema({ types: [GraphQLInt] }),
      parser.parseVariableDefinitions() ?? [],
      values,
    );
    invariant(variableValuesOrErrors.variableValues != null);
    test(inputValue, type, expected, variableValuesOrErrors.variableValues);
  }

  it('ignores variables statically', () => {
    const TestNonNull = new GraphQLNonNull(GraphQLInt);
    test('$var', TestNonNull, []);
  });

  it('truncates variable names in runtime non-null errors', () => {
    const prefix = 'V'.repeat(100);
    const name = prefix + 'X';
    const type = new GraphQLNonNull(GraphQLInt);
    testWithVariables(`($${name}: Int)`, { [name]: null }, `$${name}`, type, [
      {
        error: `Expected variable "$${prefix}..." provided to non-null type "Int!" not to be null.`,
        path: [],
      },
    ]);
    testWithVariables(`($${name}: Int)`, {}, `$${name}`, type, [
      {
        error: `Expected variable "$${prefix}..." provided to type "Int!" to provide a runtime value.`,
        path: [],
      },
    ]);
  });

  it('returns an error for null variables for non-nullable types', () => {
    const TestNonNull = new GraphQLNonNull(GraphQLInt);
    testWithVariables('($var: Int)', { var: null }, '$var', TestNonNull, [
      {
        error:
          'Expected variable "$var" provided to non-null type "Int!" not to be null.',
        path: [],
      },
    ]);
  });

  describe('for GraphQLNonNull', () => {
    const TestNonNull = new GraphQLNonNull(GraphQLInt);

    it('returns no error for non-null value', () => {
      test('1', TestNonNull, []);
    });

    it('returns an error for null value', () => {
      test('null', TestNonNull, [
        {
          error: 'Expected value of non-null type "Int!" not to be null.',
          path: [],
        },
      ]);
    });
  });

  describe('for GraphQLScalar', () => {
    const TestScalar = new GraphQLScalarType({
      name: 'TestScalar',
      parseValue(input: any) {
        invariant(typeof input === 'object' && input !== null);
        if (input.error != null) {
          throw new Error(input.error);
        }
        return input.value;
      },
    });

    it('returns no error for valid input', () => {
      test('{ value: 1 }', TestScalar, []);
    });

    it('does not pass hideSuggestions to coerceInputLiteral', (t) => {
      const coerceInputLiteral = t.mock.fn((node: unknown) => node);
      const scalar = new GraphQLScalarType({
        name: 'CustomScalar',
        coerceInputValue: (value) => value,
        coerceInputLiteral,
      });

      test('1', scalar, [], undefined, true);
      expect(coerceInputLiteral.mock.calls[0].arguments).to.have.lengthOf(1);
    });

    it('passes variable values to parseLiteral', () => {
      testWithVariables(
        '($var: Int)',
        { var: 1 },
        '{ value: $var }',
        TestScalar,
        [],
      );
    });

    it('does not pass hideSuggestions to parseLiteral', (t) => {
      const parseLiteral = t.mock.method(TestScalar, 'parseLiteral');

      test('{ value: 1 }', TestScalar, [], undefined, true);
      expect(parseLiteral.mock.calls[0].arguments).to.have.lengthOf(2);
    });

    it('returns no error for null result', () => {
      test('{ value: null }', TestScalar, []);
    });

    const Choice = new GraphQLInputObjectType({
      name: 'Choice',
      isOneOf: true,
      fields: { foo: { type: TestScalar }, bar: { type: TestScalar } },
    });

    it('rejects a null result for a OneOf field', () => {
      test('{ foo: { value: null } }', Choice, [
        {
          error:
            'Within OneOf Input Object type "Choice", exactly one field must be specified, and the value for that field must be non-null.',
          path: ['foo'],
        },
      ]);
    });

    it('reports only the field count error when both fields coerce to null', () => {
      test('{ foo: { value: null }, bar: { value: null } }', Choice, [
        {
          error:
            'Within OneOf Input Object type "Choice", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('waits for variables inside a OneOf scalar literal', () => {
      const scalar = new GraphQLScalarType({
        name: 'CustomScalar',
        parseValue(input: any) {
          return input.value ?? null;
        },
      });
      const type = new GraphQLInputObjectType({
        name: 'Choice',
        isOneOf: true,
        fields: { foo: { type: scalar } },
      });

      test('{ foo: { value: $var } }', type, []);
    });

    it('returns no error for NaN result', () => {
      test('{ value: NaN }', TestScalar, []);
    });

    it('returns an error for undefined result', () => {
      test('{}', TestScalar, [
        {
          error: 'Expected value of type "TestScalar", found: {  }.',
          path: [],
        },
      ]);
    });

    it('omits the error cause when coercion returns undefined', () => {
      const causes: Array<unknown> = [];
      validateInputLiteral(parseValue('{}'), TestScalar, (error) => {
        causes.push(error.cause);
      });
      expect(causes).to.deep.equal([undefined]);
    });

    it('reports an error thrown by a scalar', () => {
      const inputValue = '{ error: "Some error message." }';
      test(inputValue, TestScalar, [
        {
          error:
            'Expected value of type "TestScalar", but encountered error "Some error message."; found: { error: "Some error message." }.',
          path: [],
        },
      ]);
    });

    it('reports a thrown value that cannot be converted to a string', () => {
      const scalar = new GraphQLScalarType({
        name: 'TestScalar',
        parseValue() {
          throw Object.create(null);
        },
      });

      test('1', scalar, [
        { error: 'Expected value of type "TestScalar", found: 1.', path: [] },
      ]);
    });

    it('reports a string thrown by a scalar', () => {
      const TestThrowScalar = new GraphQLScalarType({
        name: 'TestScalar',
        parseValue() {
          // eslint-disable-next-line no-throw-literal, @typescript-eslint/only-throw-error
          throw 'Not an error object.';
        },
      });

      test('{}', TestThrowScalar, [
        {
          error:
            'Expected value of type "TestScalar", but encountered error "Not an error object."; found: {  }.',
          path: [],
        },
      ]);
    });
  });

  describe('for GraphQLEnum', () => {
    const TestEnum = new GraphQLEnumType({
      name: 'TestEnum',
      values: {
        FOO: { value: 'InternalFoo' },
        BAR: { value: 123456789 },
      },
    });

    it('returns no error for a known enum name', () => {
      test('FOO', TestEnum, []);

      test('BAR', TestEnum, []);
    });

    it('returns an error for unknown enum value', () => {
      test('UNKNOWN', TestEnum, [
        {
          error: 'Value "UNKNOWN" does not exist in "TestEnum" enum.',
          path: [],
        },
      ]);
    });

    it('returns an error for misspelled enum value', () => {
      test('foo', TestEnum, [
        {
          error:
            'Value "foo" does not exist in "TestEnum" enum. Did you mean the enum value "FOO"?',
          path: [],
        },
      ]);
    });

    it('returns an error for misspelled enum value (no suggestions)', () => {
      test(
        'foo',
        TestEnum,
        [
          {
            error: 'Value "foo" does not exist in "TestEnum" enum.',
            path: [],
          },
        ],
        undefined,
        true,
      );
    });

    it('returns an error for incorrect value type', () => {
      test('"FOO"', TestEnum, [
        {
          error:
            'Enum "TestEnum" cannot represent non-enum value: "FOO". Did you mean the enum value "FOO"?',
          path: [],
        },
      ]);

      test(
        '"FOO"',
        TestEnum,
        [
          {
            error: 'Enum "TestEnum" cannot represent non-enum value: "FOO".',
            path: [],
          },
        ],
        undefined,
        true,
      );

      test('"UNKNOWN"', TestEnum, [
        {
          error: 'Enum "TestEnum" cannot represent non-enum value: "UNKNOWN".',
          path: [],
        },
      ]);

      test('123', TestEnum, [
        {
          error: 'Enum "TestEnum" cannot represent non-enum value: 123.',
          path: [],
        },
      ]);

      test('{ field: "value" }', TestEnum, [
        {
          error:
            'Enum "TestEnum" cannot represent non-enum value: { field: "value" }.',
          path: [],
        },
      ]);
    });
  });

  describe('for GraphQLInputObject', () => {
    const TestInputObject = new GraphQLInputObjectType({
      name: 'TestInputObject',
      fields: {
        foo: { type: new GraphQLNonNull(GraphQLInt) },
        bar: { type: GraphQLInt },
        optional: {
          type: new GraphQLNonNull(GraphQLInt),
          default: { value: 42 },
        },
      },
    });

    it('returns no error for a valid input', () => {
      test('{ foo: 123 }', TestInputObject, []);
    });

    it('returns an error for a non-object type', () => {
      test('123', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" to be an object, found: 123.',
          path: [],
        },
      ]);
    });

    it('returns an error for an invalid field', () => {
      test('{ foo: 1.5 }', TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: 1.5',
          path: ['foo'],
        },
      ]);
    });

    it('returns multiple errors for multiple invalid fields', () => {
      test('{ foo: "abc", bar: "def" }', TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: "abc"',
          path: ['foo'],
        },
        {
          error: 'Int cannot represent non-integer value: "def"',
          path: ['bar'],
        },
      ]);
    });

    it('returns error for a missing required field', () => {
      test('{ bar: 123 }', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" to include required field "foo", found: { bar: 123 }.',
          path: [],
        },
      ]);
    });

    it('shortens the unknown field name before the literal preview', () => {
      const prefix = 'f'.repeat(100);
      const value = parseValue(`{ foo: 1, ${prefix}X: 2 }`);
      const messages: Array<string> = [];
      validateInputLiteral(value, TestInputObject, (error) => {
        messages.push(error.message);
      });
      expect(messages[0]).to.include(`unknown field "${prefix}..."`);
    });

    it('returns error for an unknown field', () => {
      test('{ foo: 123, unknownField: 123 }', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "unknownField", found: { foo: 123, unknownField: 123 }.',
          path: [],
        },
      ]);
    });

    it('returns error for a misspelled field', () => {
      test('{ foo: 123, bart: 123 }', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "bart". Did you mean "bar"? Found: { foo: 123, bart: 123 }.',
          path: [],
        },
      ]);
    });

    it('prints an object literal once for missing and unknown field errors', () => {
      const value = parseValue('{ unknownField: 123 }');
      invariant(value.kind === Kind.OBJECT);
      let reads = 0;
      Object.defineProperty(value.fields[0].value, 'value', {
        get() {
          reads++;
          return '123';
        },
      });

      const messages: Array<string> = [];
      validateInputLiteral(value, TestInputObject, (error) => {
        messages.push(error.message);
      });
      expect(messages).to.deep.equal([
        'Expected value of type "TestInputObject" to include required field "foo", found: { unknownField: 123 }.',
        'Expected value of type "TestInputObject" not to include unknown field "unknownField", found: { unknownField: 123 }.',
      ]);
      expect(reads).to.equal(1);
    });

    it('allows variables in an object, statically', () => {
      test('{ foo: $var }', TestInputObject, []);
    });

    it('allows correct use of variables', () => {
      testWithVariables(
        '($var: Int)',
        { var: 123 },
        '{ foo: $var }',
        TestInputObject,
        [],
      );
    });

    it('allows missing variables in an nullable field', () => {
      testWithVariables('', {}, '{ foo: 123, bar: $var }', TestInputObject, []);
      testWithVariables(
        '($var: Int)',
        {},
        '{ foo: 123, bar: $var }',
        TestInputObject,
        [],
      );
    });

    it('allows missing variables in an optional field', () => {
      testWithVariables(
        '($var: Int)',
        {},
        '{ foo: 123, optional: $var }',
        TestInputObject,
        [],
      );
    });

    it('errors on missing variable in an required field', () => {
      testWithVariables('($var: Int)', {}, '{ foo: $var }', TestInputObject, [
        {
          error:
            'Expected variable "$var" provided to type "Int!" to provide a runtime value.',
          path: ['foo'],
        },
      ]);
    });

    it('errors on null variable in an non-null field', () => {
      testWithVariables(
        '($var: Int)',
        { var: null },
        '{ foo: 123, optional: $var }',
        TestInputObject,
        [
          {
            error:
              'Expected variable "$var" provided to non-null type "Int!" not to be null.',
            path: ['optional'],
          },
        ],
      );
    });
  });

  describe('for GraphQLInputObject with default value', () => {
    function makeTestInputObject(defaultValue: unknown) {
      return new GraphQLInputObjectType({
        name: 'TestInputObject',
        fields: {
          foo: {
            type: new GraphQLScalarType({ name: 'TestScalar' }),
            default: { value: defaultValue },
          },
        },
      });
    }

    it('no error for no errors for valid input value', () => {
      test('{ foo: 5 }', makeTestInputObject(7), []);
    });

    it('no error for object with default value', () => {
      test('{}', makeTestInputObject(7), []);
    });

    it('no error for null as value', () => {
      test('{}', makeTestInputObject(null), []);
    });

    it('no error for NaN as value', () => {
      test('{}', makeTestInputObject(NaN), []);
    });
  });

  describe('for GraphQLInputObject that isOneOf', () => {
    const TestInputObject = new GraphQLInputObjectType({
      name: 'TestInputObject',
      fields: {
        foo: { type: GraphQLInt },
        bar: { type: GraphQLInt },
      },
      isOneOf: true,
    });

    it('returns no error for a valid input', () => {
      test('{ foo: 123 }', TestInputObject, []);
    });

    it('returns an error if more than one field is specified', () => {
      test('{ foo: 123, bar: null }', TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
    });

    it('returns an error if the one field is null', () => {
      test('{ bar: null }', TestInputObject, [
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: ['bar'],
        },
      ]);
    });

    it('returns an error for a non-object type', () => {
      test('123', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" to be an object, found: 123.',
          path: [],
        },
      ]);
    });

    it('returns an error for an invalid field', () => {
      test('{ foo: 1.5 }', TestInputObject, [
        {
          error: 'Int cannot represent non-integer value: 1.5',
          path: ['foo'],
        },
      ]);
    });

    it('returns error for an unknown field', () => {
      test('{ foo: 123, unknownField: 123 }', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "unknownField", found: { foo: 123, unknownField: 123 }.',
          path: [],
        },
      ]);
    });

    it('returns error for a misspelled field', () => {
      test('{ foo: 123, bart: 123 }', TestInputObject, [
        {
          error:
            'Expected value of type "TestInputObject" not to include unknown field "bart". Did you mean "bar"? Found: { foo: 123, bart: 123 }.',
          path: [],
        },
      ]);
    });

    it('allows variables in an object, statically', () => {
      test('{ foo: $var }', TestInputObject, []);
    });

    it('allows correct use of variables', () => {
      testWithVariables(
        '($var: Int)',
        { var: 123 },
        '{ foo: $var }',
        TestInputObject,
        [],
      );
    });

    it('truncates variable names in runtime OneOf errors', () => {
      const prefix = 'V'.repeat(100);
      const name = prefix + 'X';
      testWithVariables(
        `($${name}: Int)`,
        { [name]: null },
        `{ foo: $${name} }`,
        TestInputObject,
        [
          {
            error: `Expected variable "$${prefix}..." provided to field "foo" for OneOf Input Object type "TestInputObject" not to be null.`,
            path: [],
          },
        ],
      );
      testWithVariables(
        `($${name}: Int)`,
        {},
        `{ foo: $${name} }`,
        TestInputObject,
        [
          {
            error: `Expected variable "$${prefix}..." provided to field "foo" for OneOf Input Object type "TestInputObject" to provide a runtime value.`,
            path: [],
          },
        ],
      );
    });

    it('returns error with variable provided a value of null', () => {
      testWithVariables(
        '($var: Int)',
        { var: null },
        '{ foo: $var }',
        TestInputObject,
        [
          {
            error:
              'Expected variable "$var" provided to field "foo" for OneOf Input Object type "TestInputObject" not to be null.',
            path: [],
          },
        ],
      );
    });

    it('errors with missing variables as the additional field', () => {
      // TODO: the duplicate errors here should be combined
      testWithVariables('', {}, '{ foo: 123, bar: $var }', TestInputObject, [
        {
          error:
            'Expected variable "$var" provided to field "bar" for OneOf Input Object type "TestInputObject" to provide a runtime value.',
          path: [],
        },
        {
          error:
            'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
          path: [],
        },
      ]);
      // TODO: the duplicate errors here should be combined
      testWithVariables(
        '($var: Int)',
        {},
        '{ foo: 123, bar: $var }',
        TestInputObject,
        [
          {
            error:
              'Expected variable "$var" provided to field "bar" for OneOf Input Object type "TestInputObject" to provide a runtime value.',
            path: [],
          },
          {
            error:
              'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
            path: [],
          },
        ],
      );
    });

    it('errors with multiple variables when one is missing', () => {
      testWithVariables(
        '($foo: Int, $bar: Int)',
        { foo: 123 },
        '{ foo: $foo, bar: $bar }',
        TestInputObject,
        [
          {
            error:
              'Expected variable "$bar" provided to field "bar" for OneOf Input Object type "TestInputObject" to provide a runtime value.',
            path: [],
          },
          {
            error:
              'Within OneOf Input Object type "TestInputObject", exactly one field must be specified, and the value for that field must be non-null.',
            path: [],
          },
        ],
      );
    });
  });

  describe('for GraphQLList', () => {
    const TestList = new GraphQLList(GraphQLInt);

    it('returns no error for a valid input', () => {
      test('[1, 2, 3]', TestList, []);
    });

    it('returns an error for an invalid input', () => {
      test('[1, "b", true, 4]', TestList, [
        {
          error: 'Int cannot represent non-integer value: "b"',
          path: [1],
        },
        {
          error: 'Int cannot represent non-integer value: true',
          path: [2],
        },
      ]);
    });

    it('no error for a list for a non-list value', () => {
      test('42', TestList, []);
    });

    it('returns an error for a non-list invalid value', () => {
      test('"INVALID"', TestList, [
        {
          error: 'Int cannot represent non-integer value: "INVALID"',
          path: [],
        },
      ]);
    });

    it('no error for null for a null value', () => {
      test('null', TestList, []);
    });

    it('allows variables in a list, statically', () => {
      test('[1, $var, 3]', TestList, []);
    });

    it('allows missing variables in a list (which coerce to null)', () => {
      testWithVariables('($var: Int)', {}, '[1, $var, 3]', TestList, []);
    });

    it('errors on missing variables in a list of non-null', () => {
      const TestListNonNull = new GraphQLList(new GraphQLNonNull(GraphQLInt));
      testWithVariables('($var: Int)', {}, '[1, $var, 3]', TestListNonNull, [
        {
          error:
            'Expected variable "$var" provided to type "Int!" to provide a runtime value.',
          path: [1],
        },
      ]);
    });

    it('errors on null variables in a list of non-null', () => {
      const TestListNonNull = new GraphQLList(new GraphQLNonNull(GraphQLInt));
      testWithVariables(
        '($var: Int)',
        { var: null },
        '[1, $var, 3]',
        TestListNonNull,
        [
          {
            error:
              'Expected variable "$var" provided to non-null type "Int!" not to be null.',
            path: [1],
          },
        ],
      );
    });
  });

  describe('for nested GraphQLList', () => {
    const TestNestedList = new GraphQLList(new GraphQLList(GraphQLInt));

    it('no error for a valid input', () => {
      test('[[1], [2, 3]]', TestNestedList, []);
    });

    it('no error for a list for a non-list value', () => {
      test('42', TestNestedList, []);
    });

    it('no error for null for a null value', () => {
      test('null', TestNestedList, []);
    });

    it('no error for nested lists for nested non-list values', () => {
      test('[1, 2, 3]', TestNestedList, []);
    });

    it('no error for nested null for nested null values', () => {
      test('[42, [null], null]', TestNestedList, []);
    });
  });
});
