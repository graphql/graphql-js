/* eslint-disable import/no-deprecated */

import { describe, it } from 'node:test';

import { assert, expect } from 'chai';

import { identityFunc } from '../../jsutils/identityFunc.ts';
import type { ObjMap } from '../../jsutils/ObjMap.ts';

import { parseConstValue, parseValue } from '../../language/parser.ts';

import type { GraphQLInputType } from '../../type/definition.ts';
import {
  GraphQLEnumType,
  GraphQLInputObjectType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLScalarType,
} from '../../type/definition.ts';
import {
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLID,
  GraphQLInt,
  GraphQLString,
} from '../../type/scalars.ts';

import { valueFromAST } from '../valueFromAST.ts';

/** @deprecated use `coerceInputLiteral()` instead - will be removed in v18 */
describe('valueFromAST', () => {
  it('does not read inherited variable getters', () => {
    const prototype = Object.create(null);
    Object.defineProperty(prototype, 'value', {
      get() {
        throw new Error('Inherited getter read');
      },
    });
    const variables = Object.create(prototype);
    expect(
      valueFromAST(parseValue('$value'), GraphQLString, variables),
    ).to.equal(undefined);
    expect(
      valueFromAST(
        parseValue('[$value]'),
        new GraphQLList(GraphQLString),
        variables,
      ),
    ).to.deep.equal([null]);
    const input = new GraphQLInputObjectType({
      name: 'Input',
      fields: { a: { type: GraphQLString, defaultValue: 'default' } },
    });
    expect(
      valueFromAST(parseValue('{ a: $value }'), input, variables),
    ).to.deep.equal({ a: 'default' });
    const own = Object.assign(Object.create(null), { value: 'own' });
    expect(valueFromAST(parseValue('$value'), GraphQLString, own)).to.equal(
      'own',
    );
  });

  function expectValueFrom(
    valueText: string,
    type: GraphQLInputType,
    variables?: ObjMap<unknown>,
  ) {
    const ast = parseValue(valueText);
    const value = valueFromAST(ast, type, variables);
    return expect(value);
  }

  it('rejects empty input', () => {
    expect(valueFromAST(null, GraphQLBoolean)).to.deep.equal(undefined);
  });

  it('converts according to input coercion rules', () => {
    expectValueFrom('true', GraphQLBoolean).to.equal(true);
    expectValueFrom('false', GraphQLBoolean).to.equal(false);
    expectValueFrom('123', GraphQLInt).to.equal(123);
    expectValueFrom('123', GraphQLFloat).to.equal(123);
    expectValueFrom('123.456', GraphQLFloat).to.equal(123.456);
    expectValueFrom('"abc123"', GraphQLString).to.equal('abc123');
    expectValueFrom('123456', GraphQLID).to.equal('123456');
    expectValueFrom('"123456"', GraphQLID).to.equal('123456');
  });

  it('does not convert when input coercion rules reject a value', () => {
    expectValueFrom('123', GraphQLBoolean).to.equal(undefined);
    expectValueFrom('123.456', GraphQLInt).to.equal(undefined);
    expectValueFrom('true', GraphQLInt).to.equal(undefined);
    expectValueFrom('"123"', GraphQLInt).to.equal(undefined);
    expectValueFrom('"123"', GraphQLFloat).to.equal(undefined);
    expectValueFrom('123', GraphQLString).to.equal(undefined);
    expectValueFrom('true', GraphQLString).to.equal(undefined);
    expectValueFrom('123.456', GraphQLString).to.equal(undefined);
  });

  it('convert using parseLiteral from a custom scalar type', () => {
    const passthroughScalar = new GraphQLScalarType({
      name: 'PassthroughScalar',
      parseLiteral(node) {
        assert(node.kind === 'StringValue');
        return node.value;
      },
      parseValue: identityFunc,
    });

    expectValueFrom('"value"', passthroughScalar).to.equal('value');

    const throwScalar = new GraphQLScalarType({
      name: 'ThrowScalar',
      parseLiteral() {
        throw new Error('Test');
      },
      parseValue: identityFunc,
    });

    expectValueFrom('value', throwScalar).to.equal(undefined);

    const returnUndefinedScalar = new GraphQLScalarType({
      name: 'ReturnUndefinedScalar',
      parseLiteral() {
        return undefined;
      },
      parseValue: identityFunc,
    });

    expectValueFrom('value', returnUndefinedScalar).to.equal(undefined);
  });

  it('skips suggestions for an invalid enum literal', (t) => {
    const color = new GraphQLEnumType({ name: 'Color', values: { RED: {} } });
    const getValues = t.mock.method(color, 'getValues');

    expectValueFrom('"RED"', color).to.equal(undefined);
    expect(getValues.mock.callCount()).to.equal(0);
  });

  it('converts enum values according to input coercion rules', () => {
    const testEnum = new GraphQLEnumType({
      name: 'TestColor',
      values: {
        RED: { value: 1 },
        GREEN: { value: 2 },
        BLUE: { value: 3 },
        NULL: { value: null },
        NAN: { value: NaN },
        NO_CUSTOM_VALUE: { value: undefined },
      },
    });

    expectValueFrom('RED', testEnum).to.equal(1);
    expectValueFrom('BLUE', testEnum).to.equal(3);
    expectValueFrom('3', testEnum).to.equal(undefined);
    expectValueFrom('"BLUE"', testEnum).to.equal(undefined);
    expectValueFrom('null', testEnum).to.equal(null);
    expectValueFrom('NULL', testEnum).to.equal(null);
    expectValueFrom('NULL', new GraphQLNonNull(testEnum)).to.equal(null);
    expectValueFrom('NAN', testEnum).to.deep.equal(NaN);
    expectValueFrom('NO_CUSTOM_VALUE', testEnum).to.equal('NO_CUSTOM_VALUE');
  });

  // Boolean!
  const nonNullBool = new GraphQLNonNull(GraphQLBoolean);
  // [Boolean]
  const listOfBool = new GraphQLList(GraphQLBoolean);
  // [Boolean!]
  const listOfNonNullBool = new GraphQLList(nonNullBool);
  // [Boolean]!
  const nonNullListOfBool = new GraphQLNonNull(listOfBool);
  // [Boolean!]!
  const nonNullListOfNonNullBool = new GraphQLNonNull(listOfNonNullBool);

  it('coerces to null unless non-null', () => {
    expectValueFrom('null', GraphQLBoolean).to.equal(null);
    expectValueFrom('null', nonNullBool).to.equal(undefined);
  });

  it('coerces lists of values', () => {
    expectValueFrom('true', listOfBool).to.deep.equal([true]);
    expectValueFrom('123', listOfBool).to.equal(undefined);
    expectValueFrom('null', listOfBool).to.equal(null);
    expectValueFrom('[true, false]', listOfBool).to.deep.equal([true, false]);
    expectValueFrom('[true, 123]', listOfBool).to.equal(undefined);
    expectValueFrom('[true, null]', listOfBool).to.deep.equal([true, null]);
    expectValueFrom('{ true: true }', listOfBool).to.equal(undefined);
  });

  it('coerces non-null lists of values', () => {
    expectValueFrom('true', nonNullListOfBool).to.deep.equal([true]);
    expectValueFrom('123', nonNullListOfBool).to.equal(undefined);
    expectValueFrom('null', nonNullListOfBool).to.equal(undefined);
    expectValueFrom('[true, false]', nonNullListOfBool).to.deep.equal([
      true,
      false,
    ]);
    expectValueFrom('[true, 123]', nonNullListOfBool).to.equal(undefined);
    expectValueFrom('[true, null]', nonNullListOfBool).to.deep.equal([
      true,
      null,
    ]);
  });

  it('coerces lists of non-null values', () => {
    expectValueFrom('true', listOfNonNullBool).to.deep.equal([true]);
    expectValueFrom('123', listOfNonNullBool).to.equal(undefined);
    expectValueFrom('null', listOfNonNullBool).to.equal(null);
    expectValueFrom('[true, false]', listOfNonNullBool).to.deep.equal([
      true,
      false,
    ]);
    expectValueFrom('[true, 123]', listOfNonNullBool).to.equal(undefined);
    expectValueFrom('[true, null]', listOfNonNullBool).to.equal(undefined);
  });

  it('coerces non-null lists of non-null values', () => {
    expectValueFrom('true', nonNullListOfNonNullBool).to.deep.equal([true]);
    expectValueFrom('123', nonNullListOfNonNullBool).to.equal(undefined);
    expectValueFrom('null', nonNullListOfNonNullBool).to.equal(undefined);
    expectValueFrom('[true, false]', nonNullListOfNonNullBool).to.deep.equal([
      true,
      false,
    ]);
    expectValueFrom('[true, 123]', nonNullListOfNonNullBool).to.equal(
      undefined,
    );
    expectValueFrom('[true, null]', nonNullListOfNonNullBool).to.equal(
      undefined,
    );
  });

  const testInputObj = new GraphQLInputObjectType({
    name: 'TestInput',
    fields: {
      int: { type: GraphQLInt, defaultValue: 42 },
      bool: { type: GraphQLBoolean },
      requiredBool: { type: nonNullBool },
    },
  });
  const testOneOfInputObj = new GraphQLInputObjectType({
    name: 'TestOneOfInput',
    fields: {
      a: { type: GraphQLString },
      b: { type: GraphQLString },
    },
    isOneOf: true,
  });

  it('coerces input objects according to input coercion rules', () => {
    expectValueFrom('null', testInputObj).to.equal(null);
    expectValueFrom('123', testInputObj).to.equal(undefined);
    expectValueFrom('[]', testInputObj).to.equal(undefined);
    expectValueFrom(
      '{ int: 123, requiredBool: false }',
      testInputObj,
    ).to.deep.equal({
      int: 123,
      requiredBool: false,
    });
    expectValueFrom(
      '{ bool: true, requiredBool: false }',
      testInputObj,
    ).to.deep.equal({
      int: 42,
      bool: true,
      requiredBool: false,
    });
    expectValueFrom(
      '{ bool: true, requiredBool: false, unknown: true }',
      testInputObj,
    ).to.equal(undefined);
    expectValueFrom('{ int: true, requiredBool: true }', testInputObj).to.equal(
      undefined,
    );
    expectValueFrom('{ requiredBool: null }', testInputObj).to.equal(undefined);
    expectValueFrom('{ bool: true }', testInputObj).to.equal(undefined);
    expectValueFrom('{ a: "abc" }', testOneOfInputObj).to.deep.equal({
      a: 'abc',
    });
    expectValueFrom('{ b: "def" }', testOneOfInputObj).to.deep.equal({
      b: 'def',
    });
    expectValueFrom('{ a: "abc", b: null }', testOneOfInputObj).to.deep.equal(
      undefined,
    );
    expectValueFrom('{ a: null }', testOneOfInputObj).to.equal(undefined);
    expectValueFrom('{ a: 1 }', testOneOfInputObj).to.equal(undefined);
    expectValueFrom('{ a: "abc", b: "def" }', testOneOfInputObj).to.equal(
      undefined,
    );
    expectValueFrom('{ a: "abc", c: "def" }', testOneOfInputObj).to.equal(
      undefined,
    );
    expectValueFrom('{}', testOneOfInputObj).to.equal(undefined);
    expectValueFrom('{ c: "abc" }', testOneOfInputObj).to.equal(undefined);
  });

  it('uses default values provided as values or literals', () => {
    const inputObj = new GraphQLInputObjectType({
      name: 'TestInputWithDefaults',
      fields: {
        value: { type: GraphQLInt, default: { value: 42 } },
        literal: {
          type: new GraphQLNonNull(GraphQLInt),
          default: { literal: parseConstValue('5') },
        },
        nullable: {
          type: GraphQLInt,
          default: { literal: parseConstValue('null') },
        },
      },
    });

    expectValueFrom('{}', inputObj).to.deep.equal({
      value: 42,
      literal: 5,
      nullable: null,
    });
    expectValueFrom(
      '{ value: $foo, literal: $foo }',
      inputObj,
      {},
    ).to.deep.equal({ value: 42, literal: 5, nullable: null });
    expectValueFrom(
      '{ value: 1, literal: 2, nullable: 3 }',
      inputObj,
    ).to.deep.equal({ value: 1, literal: 2, nullable: 3 });
    expectValueFrom('{ literal: null }', inputObj).to.equal(undefined);
  });

  it('accepts variable values assuming already coerced', () => {
    expectValueFrom('$var', GraphQLBoolean, {}).to.equal(undefined);
    expectValueFrom('$var', GraphQLBoolean, { var: true }).to.equal(true);
    expectValueFrom('$var', GraphQLBoolean, { var: null }).to.equal(null);
    expectValueFrom('$var', nonNullBool, { var: null }).to.equal(undefined);
    expectValueFrom('$toString', GraphQLBoolean, {}).to.equal(undefined);
    expectValueFrom('$var', GraphQLBoolean, { var: undefined }).to.equal(
      undefined,
    );
  });

  it('asserts variables are provided as items in lists', () => {
    expectValueFrom('[ $foo ]', listOfBool, {}).to.deep.equal([null]);
    expectValueFrom('[ $foo ]', listOfBool, { foo: undefined }).to.deep.equal([
      null,
    ]);
    expectValueFrom('[ $foo ]', listOfNonNullBool, {}).to.equal(undefined);
    expectValueFrom('[ $toString ]', listOfBool, {}).to.deep.equal([null]);
    expectValueFrom('[ $foo ]', listOfNonNullBool, {
      foo: true,
    }).to.deep.equal([true]);
    // Note: variables are expected to have already been coerced, so we
    // do not expect the singleton wrapping behavior for variables.
    expectValueFrom('$foo', listOfNonNullBool, { foo: true }).to.equal(true);
    expectValueFrom('$foo', listOfNonNullBool, { foo: [true] }).to.deep.equal([
      true,
    ]);
  });

  it('omits input object fields for unprovided variables', () => {
    expectValueFrom(
      '{ int: $foo, bool: $foo, requiredBool: true }',
      testInputObj,
      {},
    ).to.deep.equal({ int: 42, requiredBool: true });

    expectValueFrom('{ requiredBool: $foo }', testInputObj, {}).to.equal(
      undefined,
    );

    expectValueFrom('{ requiredBool: $foo }', testInputObj, {
      foo: true,
    }).to.deep.equal({
      int: 42,
      requiredBool: true,
    });

    expectValueFrom(
      '{ int: $toString, requiredBool: true }',
      testInputObj,
      {},
    ).to.deep.equal({
      int: 42,
      requiredBool: true,
    });
  });

  it('rejects multiple oneOf fields when one variable is unprovided', () => {
    expectValueFrom('{ a: $a, b: $b }', testOneOfInputObj, {
      a: 'abc',
    }).to.equal(undefined);
  });
});
