import { describe, it } from 'node:test';

import { expect } from 'chai';

import { expectJSON } from '../../__testUtils__/expectJSON.ts';

import { parseConstValue } from '../../language/parser.ts';

import { introspectionFromSchema } from '../../utilities/introspectionFromSchema.ts';

import { graphqlSync } from '../../graphql.ts';

import { GraphQLEnumType, GraphQLObjectType } from '../definition.ts';
import { GraphQLBoolean, GraphQLInt, GraphQLString } from '../scalars.ts';
import { GraphQLSchema } from '../schema.ts';

const ColorType = new GraphQLEnumType({
  name: 'Color',
  values: {
    RED: { value: 0 },
    GREEN: { value: 1 },
    BLUE: { value: 2 },
  },
});

const Complex1 = { someRandomObject: new Date() };
const Complex2 = { someRandomValue: 123 };

const ComplexEnum = new GraphQLEnumType({
  name: 'Complex',
  values: {
    ONE: { value: Complex1 },
    TWO: { value: Complex2 },
  },
});

const ThunkValuesEnum = new GraphQLEnumType({
  name: 'ThunkValues',
  values: () => ({
    A: { value: 'a' },
    B: { value: 'b' },
  }),
});

const QueryType = new GraphQLObjectType({
  name: 'Query',
  fields: {
    colorEnum: {
      type: ColorType,
      args: {
        fromEnum: { type: ColorType },
        fromInt: { type: GraphQLInt },
        fromString: { type: GraphQLString },
      },
      resolve(_source, { fromEnum, fromInt, fromString }) {
        return fromInt !== undefined
          ? fromInt
          : fromString !== undefined
            ? fromString
            : fromEnum;
      },
    },
    colorInt: {
      type: GraphQLInt,
      args: {
        fromEnum: { type: ColorType },
      },
      resolve(_source, { fromEnum }) {
        return fromEnum;
      },
    },
    complexEnum: {
      type: ComplexEnum,
      args: {
        fromEnum: {
          type: ComplexEnum,
          default: { value: 'ONE' },
        },
        provideGoodValue: { type: GraphQLBoolean },
        provideBadValue: { type: GraphQLBoolean },
      },
      resolve(_source, { fromEnum, provideGoodValue, provideBadValue }) {
        if (provideGoodValue === true) {
          // Note: this is one of the references of the internal values which
          // ComplexEnum allows.
          return Complex2;
        }
        if (provideBadValue === true) {
          // Note: similar shape, but not the same *reference*
          // as Complex2 above. Enum internal values require === equality.
          return { someRandomValue: 123 };
        }
        return fromEnum;
      },
    },
    complexEnumWithLegacyDefault: {
      type: ComplexEnum,
      args: {
        fromEnum: {
          type: ComplexEnum,
          defaultValue: Complex1,
        },
      },
      resolve(_source, { fromEnum }) {
        return fromEnum;
      },
    },
    thunkValuesString: {
      type: GraphQLString,
      args: {
        fromEnum: { type: ThunkValuesEnum },
      },
      resolve(_source, { fromEnum }) {
        return fromEnum;
      },
    },
  },
});

const MutationType = new GraphQLObjectType({
  name: 'Mutation',
  fields: {
    favoriteEnum: {
      type: ColorType,
      args: { color: { type: ColorType } },
      resolve: (_source, { color }) => color,
    },
  },
});

const SubscriptionType = new GraphQLObjectType({
  name: 'Subscription',
  fields: {
    subscribeToEnum: {
      type: ColorType,
      args: { color: { type: ColorType } },
      resolve: (_source, { color }) => color,
    },
  },
});

const schema = new GraphQLSchema({
  query: QueryType,
  mutation: MutationType,
  subscription: SubscriptionType,
});

function executeQuery(
  source: string,
  variableValues?: { readonly [variable: string]: unknown },
  hideSuggestions = false,
) {
  return graphqlSync({
    schema,
    source,
    variableValues,
    hideSuggestions,
  });
}

describe('Type System: Enum Values', () => {
  it('accepts enum literals as input', () => {
    const result = executeQuery('{ colorInt(fromEnum: GREEN) }');

    expect(result).to.deep.equal({
      data: { colorInt: 1 },
    });
  });

  it('enum may be output type', () => {
    const result = executeQuery('{ colorEnum(fromInt: 1) }');

    expect(result).to.deep.equal({
      data: { colorEnum: 'GREEN' },
    });
  });

  it('enum may be both input and output type', () => {
    const result = executeQuery('{ colorEnum(fromEnum: GREEN) }');

    expect(result).to.deep.equal({
      data: { colorEnum: 'GREEN' },
    });
  });

  it('does not accept string literals', () => {
    const result = executeQuery('{ colorEnum(fromEnum: "GREEN") }');

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Enum "Color" cannot represent non-enum value: "GREEN". Did you mean the enum value "GREEN"?',
          locations: [{ line: 1, column: 23 }],
        },
      ],
    });
  });

  it('shortens unknown enum values in variable errors', () => {
    const prefix = 'A'.repeat(100);
    expect(() => ColorType.coerceInputValue(prefix + 'B')).to.throw(
      `Value "${prefix}..." does not exist in "Color" enum.`,
    );
  });

  it('uses the full enum literal for suggestions', () => {
    const name = 'A'.repeat(1000);
    const type = new GraphQLEnumType({
      name: 'Color',
      values: { [name]: {} },
    });
    const value = name + name;

    expect(() => type.coerceInputLiteral(parseConstValue(value))).to.throw(
      /^Value "A{1000}\.\.\." does not exist in "Color" enum\.$/,
    );
  });

  it('omits suggestions for truncated non-enum literals', () => {
    const name = 'A'.repeat(1000);
    const type = new GraphQLEnumType({
      name: 'Color',
      values: { [name]: {} },
    });
    const value = parseConstValue(`"${name}${name}"`);

    expect(() => type.coerceInputLiteral(value)).to.throw(
      /^Enum "Color" cannot represent non-enum value: "A{999}\.\.\.\.$/,
    );
  });

  it('does not accept values not in the enum', () => {
    const result = executeQuery('{ colorEnum(fromEnum: GREENISH) }');

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Value "GREENISH" does not exist in "Color" enum. Did you mean the enum value "GREEN"?',
          locations: [{ line: 1, column: 23 }],
        },
      ],
    });
  });

  it('does not accept values not in the enum (no suggestions)', () => {
    const result = executeQuery(
      '{ colorEnum(fromEnum: GREENISH) }',
      undefined,
      true,
    );

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'Value "GREENISH" does not exist in "Color" enum.',
          locations: [{ line: 1, column: 23 }],
        },
      ],
    });
  });

  it('does not accept values with incorrect casing', () => {
    const result = executeQuery('{ colorEnum(fromEnum: green) }');

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Value "green" does not exist in "Color" enum. Did you mean the enum value "GREEN" or "RED"?',
          locations: [{ line: 1, column: 23 }],
        },
      ],
    });
  });

  it('does not accept incorrect internal value', () => {
    const result = executeQuery('{ colorEnum(fromString: "GREEN") }');

    expectJSON(result).toDeepEqual({
      data: { colorEnum: null },
      errors: [
        {
          message: 'Enum "Color" cannot represent value: "GREEN"',
          locations: [{ line: 1, column: 3 }],
          path: ['colorEnum'],
        },
      ],
    });
  });

  it('does not accept internal value in place of enum literal', () => {
    const result = executeQuery('{ colorEnum(fromEnum: 1) }');

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'Enum "Color" cannot represent non-enum value: 1.',
          locations: [{ line: 1, column: 23 }],
        },
      ],
    });
  });

  it('does not accept enum literal in place of int', () => {
    const result = executeQuery('{ colorEnum(fromInt: GREEN) }');

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'Int cannot represent non-integer value: GREEN',
          locations: [{ line: 1, column: 22 }],
        },
      ],
    });
  });

  it('accepts JSON string as enum variable', () => {
    const doc = 'query ($color: Color!) { colorEnum(fromEnum: $color) }';
    const result = executeQuery(doc, { color: 'BLUE' });

    expect(result).to.deep.equal({
      data: { colorEnum: 'BLUE' },
    });
  });

  it('accepts enum literals as input arguments to mutations', () => {
    const doc = 'mutation ($color: Color!) { favoriteEnum(color: $color) }';
    const result = executeQuery(doc, { color: 'GREEN' });

    expect(result).to.deep.equal({
      data: { favoriteEnum: 'GREEN' },
    });
  });

  it('accepts enum literals as input arguments to subscriptions', () => {
    const doc =
      'subscription ($color: Color!) { subscribeToEnum(color: $color) }';
    const result = executeQuery(doc, { color: 'GREEN' });

    expect(result).to.deep.equal({
      data: { subscribeToEnum: 'GREEN' },
    });
  });

  it('does not accept internal value as enum variable', () => {
    const doc = 'query ($color: Color!) { colorEnum(fromEnum: $color) }';
    const result = executeQuery(doc, { color: 2 });

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Variable "$color" has invalid value: Enum "Color" cannot represent non-string value: 2.',
          locations: [{ line: 1, column: 8 }],
        },
      ],
    });
  });

  it('does not accept string variables as enum input', () => {
    const doc = 'query ($color: String!) { colorEnum(fromEnum: $color) }';
    const result = executeQuery(doc, { color: 'BLUE' });

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Variable "$color" of type "String!" used in position expecting type "Color".',
          locations: [
            { line: 1, column: 8 },
            { line: 1, column: 47 },
          ],
        },
      ],
    });
  });

  it('does not accept internal value variable as enum input', () => {
    const doc = 'query ($color: Int!) { colorEnum(fromEnum: $color) }';
    const result = executeQuery(doc, { color: 2 });

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Variable "$color" of type "Int!" used in position expecting type "Color".',
          locations: [
            { line: 1, column: 8 },
            { line: 1, column: 44 },
          ],
        },
      ],
    });
  });

  it('enum value may have an internal value of 0', () => {
    const result = executeQuery(`
      {
        colorEnum(fromEnum: RED)
        colorInt(fromEnum: RED)
      }
    `);

    expect(result).to.deep.equal({
      data: {
        colorEnum: 'RED',
        colorInt: 0,
      },
    });
  });

  it('enum inputs may be nullable', () => {
    const result = executeQuery(`
      {
        colorEnum
        colorInt
      }
    `);

    expect(result).to.deep.equal({
      data: {
        colorEnum: null,
        colorInt: null,
      },
    });
  });

  it('presents a getValues() API for complex enums', () => {
    const values = ComplexEnum.getValues();

    expect(values).to.have.lengthOf(2);

    expect(values[0]).to.deep.include({
      parentEnum: ComplexEnum,
      name: 'ONE',
      description: undefined,
      value: Complex1,
      deprecationReason: undefined,
      extensions: {},
      astNode: undefined,
    });

    expect(values[1]).to.deep.include({
      parentEnum: ComplexEnum,
      name: 'TWO',
      description: undefined,
      value: Complex2,
      deprecationReason: undefined,
      extensions: {},
      astNode: undefined,
    });
  });

  it('presents a getValue() API for complex enums', () => {
    const oneValue = ComplexEnum.getValue('ONE');
    expect(oneValue).to.include({ name: 'ONE', value: Complex1 });

    // @ts-expect-error
    const badUsage = ComplexEnum.getValue(Complex1);
    expect(badUsage).to.equal(undefined);
  });

  it('may be internally represented with complex values', () => {
    const result = executeQuery(`
      {
        first: complexEnum
        second: complexEnum(fromEnum: TWO)
        good: complexEnum(provideGoodValue: true)
        bad: complexEnum(provideBadValue: true)
      }
    `);

    expectJSON(result).toDeepEqual({
      data: {
        first: 'ONE',
        second: 'TWO',
        good: 'TWO',
        bad: null,
      },
      errors: [
        {
          message:
            'Enum "Complex" cannot represent value: { someRandomValue: 123 }',
          locations: [{ line: 6, column: 9 }],
          path: ['bad'],
        },
      ],
    });
  });

  it('may be internally represented with complex values using legacy internal defaults', () => {
    const result = executeQuery(`
      {
        complexEnumWithLegacyDefault
      }
    `);

    expectJSON(result).toDeepEqual({
      data: {
        complexEnumWithLegacyDefault: 'ONE',
      },
    });
  });

  it('may have values specified via a callback', () => {
    const result = executeQuery('{ thunkValuesString(fromEnum: B) }');

    expect(result).to.deep.equal({
      data: { thunkValuesString: 'b' },
    });
  });

  it('can be introspected without error', () => {
    expect(() => introspectionFromSchema(schema)).to.not.throw();
  });
});
