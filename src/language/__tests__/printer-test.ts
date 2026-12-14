import { describe, it } from 'node:test';

import { expect } from 'chai';

import { dedent, dedentString } from '../../__testUtils__/dedent.ts';
import { kitchenSinkQuery } from '../../__testUtils__/kitchenSinkQuery.ts';

import { Kind } from '../kinds.ts';
import { parse, parseSchemaCoordinate, parseValue } from '../parser.ts';
import { print, printForError } from '../printer.ts';
import { visit } from '../visitor.ts';

describe('Printer: Query document', () => {
  it('limits indentation depth when requested', () => {
    const ast = parse('{ a { b { c } } }');
    expect(print(ast, { maxIndentDepth: 0 })).to.equal('{ a { b { c } } }');
    expect(print(ast, { maxIndentDepth: 1 })).to.equal('{\n  a { b { c } }\n}');
    expect(print(ast, {})).to.equal(print(ast));
  });

  it('preserves block strings when indentation is disabled', () => {
    const value = parseValue('"""first\nsecond"""');

    expect(print(value, { maxIndentDepth: 0 })).to.equal(
      '"""\nfirst\nsecond\n"""',
    );
  });

  it('limits error indentation to 100 levels', () => {
    const source = '['.repeat(200) + '0' + ']'.repeat(200);
    const ast = parseValue(source);
    const printed = printForError(ast);

    expect(print(ast)).to.include('\n' + ' '.repeat(201));
    expect(printed).to.include('\n' + ' '.repeat(200));
    expect(printed).to.not.include('\n' + ' '.repeat(201));
    expect(printed.replaceAll(/\s/g, '')).to.equal(source);
  });

  it('prints minimal ast', () => {
    const ast = {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'foo' },
    } as const;
    expect(print(ast)).to.equal('foo');
  });

  it('prints shared frozen nodes without modifying them', () => {
    const name = Object.freeze({ kind: Kind.NAME, value: 'field' } as const);
    const field = Object.freeze({ kind: Kind.FIELD, name } as const);
    const ast = Object.freeze({
      kind: Kind.SELECTION_SET,
      selections: Object.freeze([field, field]),
    } as const);

    expect(print(ast)).to.equal('{\n  field\n  field\n}');
    expect(print(ast, { maxIndentDepth: 0 })).to.equal('{ field field }');
  });

  it('prints empty selection sets', () => {
    const ast = parse('{ foo { } bar { ... on Baz { } } }', {
      allowEmptySelectionSets: true,
    });
    expect(print(ast)).to.equal(dedent`
      {
        foo {}
        bar {
          ... on Baz {}
        }
      }
    `);

    const emptyOperationAST = parse('{ }', {
      allowEmptySelectionSets: true,
    });
    expect(print(emptyOperationAST)).to.equal('{}');
  });

  it('prints empty types', () => {
    const sdl = dedent`
      type EmptyObject {}

      interface EmptyInterface {}

      union EmptyUnion = {}

      input EmptyInput {}

      enum EmptyEnum {}

      extend type EmptyObject {}

      extend interface EmptyInterface {}

      extend union EmptyUnion = {}

      extend input EmptyInput {}

      extend enum EmptyEnum {}

      type IncompleteObject

      union IncompleteUnion
    `;
    const ast = parse(sdl, { experimentalAllowEmptyTypes: true });
    expect(print(ast, { experimentalAllowEmptyTypes: true })).to.equal(sdl);
  });

  it('prints empty types without braces by default', () => {
    const ast = parse(
      `
        type EmptyObject {}
        interface EmptyInterface {}
        union EmptyUnion = {}
        input EmptyInput {}
        enum EmptyEnum {}
        extend type EmptyObject {}
        extend interface EmptyInterface {}
        extend union EmptyUnion = {}
        extend input EmptyInput {}
        extend enum EmptyEnum {}
      `,
      { experimentalAllowEmptyTypes: true },
    );
    const printed = print(ast);
    expect(printed).to.equal(dedent`
      type EmptyObject

      interface EmptyInterface

      union EmptyUnion

      input EmptyInput

      enum EmptyEnum

      extend type EmptyObject

      extend interface EmptyInterface

      extend union EmptyUnion

      extend input EmptyInput

      extend enum EmptyEnum
    `);
    expect(print(ast, { experimentalAllowEmptyTypes: false })).to.equal(
      printed,
    );
  });

  it('round-trips a type whose fields were all removed', () => {
    const ast = parse(dedent`
      input Filter {
        archived: Boolean @deprecated
      }

      extend input Filter {
        label: String
      }
    `);
    const stripped = visit(ast, {
      InputValueDefinition: (node) =>
        node.directives?.some(
          (directive) => directive.name.value === 'deprecated',
        ) === true
          ? null
          : undefined,
    });

    const printed = print(stripped);
    expect(printed).to.equal(dedent`
      input Filter

      extend input Filter {
        label: String
      }
    `);
    expect(print(parse(printed))).to.equal(printed);

    const printedWithEmptyTypes = print(stripped, {
      experimentalAllowEmptyTypes: true,
    });
    expect(printedWithEmptyTypes).to.equal(dedent`
      input Filter {}

      extend input Filter {
        label: String
      }
    `);
    expect(() => parse(printedWithEmptyTypes)).to.throw('Syntax Error');
    expect(
      print(
        parse(printedWithEmptyTypes, { experimentalAllowEmptyTypes: true }),
        {
          experimentalAllowEmptyTypes: true,
        },
      ),
    ).to.equal(printedWithEmptyTypes);
  });

  it('produces helpful error messages', () => {
    const badAST = { random: 'Data' };

    // @ts-expect-error
    expect(() => print(badAST)).to.throw(
      'Invalid AST Node: { random: "Data" }.',
    );
  });

  it('correctly prints non-query operations without name', () => {
    const queryASTShorthanded = parse('query { id, name }');
    expect(print(queryASTShorthanded)).to.equal(dedent`
      {
        id
        name
      }
    `);

    const mutationAST = parse('mutation { id, name }');
    expect(print(mutationAST)).to.equal(dedent`
      mutation {
        id
        name
      }
    `);

    const queryASTWithArtifacts = parse(
      'query ($foo: TestType) @testDirective { id, name }',
    );
    expect(print(queryASTWithArtifacts)).to.equal(dedent`
      query ($foo: TestType) @testDirective {
        id
        name
      }
    `);

    const mutationASTWithArtifacts = parse(
      'mutation ($foo: TestType) @testDirective { id, name }',
    );
    expect(print(mutationASTWithArtifacts)).to.equal(dedent`
      mutation ($foo: TestType) @testDirective {
        id
        name
      }
    `);
  });

  it('prints query with variable directives', () => {
    const queryASTWithVariableDirective = parse(
      'query ($foo: TestType = { a: 123 } @testDirective(if: true) @test) { id }',
    );
    expect(print(queryASTWithVariableDirective)).to.equal(dedent`
      query ($foo: TestType = { a: 123 } @testDirective(if: true) @test) {
        id
      }
    `);
  });

  it('keeps arguments on one line if line is short (<= 80 chars)', () => {
    const printed = print(
      parse('{trip(wheelchair:false arriveBy:false){dateTime}}'),
    );

    expect(printed).to.equal(dedent`
      {
        trip(wheelchair: false, arriveBy: false) {
          dateTime
        }
      }
    `);
  });

  it('puts arguments on multiple lines if line is long (> 80 chars)', () => {
    const printed = print(
      parse(
        '{trip(wheelchair:false arriveBy:false includePlannedCancellations:true transitDistanceReluctance:2000){dateTime}}',
      ),
    );

    expect(printed).to.equal(dedent`
      {
        trip(
          wheelchair: false
          arriveBy: false
          includePlannedCancellations: true
          transitDistanceReluctance: 2000
        ) {
          dateTime
        }
      }
    `);
  });

  it('puts large object values on multiple lines if line is long (> 80 chars)', () => {
    const printed = print(
      parse(
        '{trip(obj:{wheelchair:false,smallObj:{a: 1},largeObj:{wheelchair:false,smallObj:{a: 1},arriveBy:false,includePlannedCancellations:true,transitDistanceReluctance:2000,anotherLongFieldName:"Lots and lots and lots and lots of text"},arriveBy:false,includePlannedCancellations:true,transitDistanceReluctance:2000,anotherLongFieldName:"Lots and lots and lots and lots of text"}){dateTime}}',
      ),
    );

    expect(printed).to.equal(dedent`
      {
        trip(
          obj: {
            wheelchair: false
            smallObj: { a: 1 }
            largeObj: {
              wheelchair: false
              smallObj: { a: 1 }
              arriveBy: false
              includePlannedCancellations: true
              transitDistanceReluctance: 2000
              anotherLongFieldName: "Lots and lots and lots and lots of text"
            }
            arriveBy: false
            includePlannedCancellations: true
            transitDistanceReluctance: 2000
            anotherLongFieldName: "Lots and lots and lots and lots of text"
          }
        ) {
          dateTime
        }
      }
    `);
  });

  it('puts large list values on multiple lines if line is long (> 80 chars)', () => {
    const printed = print(
      parse(
        '{trip(list:[["small array", "small", "small"], ["Lots and lots and lots and lots of text", "Lots and lots and lots and lots of text", "Lots and lots and lots and lots of text"]]){dateTime}}',
      ),
    );

    expect(printed).to.equal(dedent`
      {
        trip(
          list: [
            ["small array", "small", "small"]
            [
              "Lots and lots and lots and lots of text"
              "Lots and lots and lots and lots of text"
              "Lots and lots and lots and lots of text"
            ]
          ]
        ) {
          dateTime
        }
      }
    `);
  });

  it('prints fragment with argument definition directives', () => {
    const fragmentWithArgumentDefinitionDirective = parse(
      'fragment Foo($foo: TestType @test) on TestType @testDirective { id }',
      { experimentalFragmentArguments: true },
    );
    expect(print(fragmentWithArgumentDefinitionDirective)).to.equal(dedent`
      fragment Foo($foo: TestType @test) on TestType @testDirective {
        id
      }
    `);
  });

  it('correctly prints fragment defined arguments', () => {
    const fragmentWithArgumentDefinition = parse(
      `
        fragment Foo($a: ComplexType, $b: Boolean = false) on TestType {
          id
        }
      `,
      { experimentalFragmentArguments: true },
    );
    expect(print(fragmentWithArgumentDefinition)).to.equal(dedent`
      fragment Foo($a: ComplexType, $b: Boolean = false) on TestType {
        id
      }
    `);
  });

  it('prints fragment spread with arguments', () => {
    const fragmentSpreadWithArguments = parse(
      'fragment Foo on TestType { ...Bar(a: {x: $x}, b: true) }',
      { experimentalFragmentArguments: true },
    );
    expect(print(fragmentSpreadWithArguments)).to.equal(dedent`
      fragment Foo on TestType {
        ...Bar(a: { x: $x }, b: true)
      }
    `);
  });

  it('prints fragment spread with multi-line arguments', () => {
    const fragmentSpreadWithArguments = parse(
      'fragment Foo on TestType { ...Bar(a: {x: $x, y: $y, z: $z, xy: $xy}, b: true, c: "a long string extending arguments over max length") }',
      { experimentalFragmentArguments: true },
    );
    expect(print(fragmentSpreadWithArguments)).to.equal(dedent`
      fragment Foo on TestType {
        ...Bar(
          a: { x: $x, y: $y, z: $z, xy: $xy }
          b: true
          c: "a long string extending arguments over max length"
        )
      }
    `);
  });

  it('prints fragment', () => {
    const printed = print(
      parse('"Fragment description" fragment Foo on Bar { baz }'),
    );

    expect(printed).to.equal(dedent`
      "Fragment description"
      fragment Foo on Bar {
        baz
      }
    `);
  });

  it('prints kitchen sink without altering ast', () => {
    const ast = parse(kitchenSinkQuery, { noLocation: true });

    const astBeforePrintCall = JSON.stringify(ast);
    const printed = print(ast);
    const printedAST = parse(printed, { noLocation: true });

    expect(printedAST).to.deep.equal(ast);
    expect(JSON.stringify(ast)).to.equal(astBeforePrintCall);

    expect(printed).to.equal(
      dedentString(String.raw`
      "Query description"
      query queryName(
      "Very complex variable"
      $foo: ComplexType
      $site: Site = MOBILE
      ) @onQuery {
        whoever123is: node(id: [123, 456]) {
          id
          ... on User @onInlineFragment {
            field2 {
              id
              alias: field1(first: 10, after: $foo) @include(if: $foo) {
                id
                ...frag @onFragmentSpread
              }
            }
          }
          ... @skip(unless: $foo) {
            id
          }
          ... {
            id
          }
        }
      }

      mutation likeStory @onMutation {
        like(story: 123) @onField {
          story {
            id @onField
          }
        }
      }

      subscription StoryLikeSubscription($input: StoryLikeSubscribeInput @onVariableDefinition) @onSubscription {
        storyLikeSubscribe(input: $input) {
          story {
            likers {
              count
            }
            likeSentence {
              text
            }
          }
        }
      }

      """Fragment description"""
      fragment frag on Friend @onFragmentDefinition {
        foo(
          size: $size
          bar: $b
          obj: { key: "value", block: """
          block string uses \"""
          """ }
        )
      }

      {
        unnamed(truthy: true, falsy: false, nullish: null)
        query
      }

      {
        __typename
      }
    `),
    );
  });

  it('prints schema coordinates', () => {
    expect(print(parseSchemaCoordinate('Name'))).to.equal('Name');
    expect(print(parseSchemaCoordinate('Name.field'))).to.equal('Name.field');
    expect(print(parseSchemaCoordinate('Name.field(arg:)'))).to.equal(
      'Name.field(arg:)',
    );
    expect(print(parseSchemaCoordinate('@name'))).to.equal('@name');
    expect(print(parseSchemaCoordinate('@name(arg:)'))).to.equal('@name(arg:)');
    expect(print(parseSchemaCoordinate('__Type'))).to.equal('__Type');
    expect(print(parseSchemaCoordinate('Type.__metafield'))).to.equal(
      'Type.__metafield',
    );
    expect(print(parseSchemaCoordinate('Type.__metafield(arg:)'))).to.equal(
      'Type.__metafield(arg:)',
    );
  });

  it('throws syntax error for ignored tokens in schema coordinates', () => {
    expect(() => print(parseSchemaCoordinate('# foo\nName'))).to.throw(
      'Syntax Error: Invalid character: "#"',
    );
    expect(() => print(parseSchemaCoordinate('\nName'))).to.throw(
      'Syntax Error: Invalid character: U+000A.',
    );
    expect(() => print(parseSchemaCoordinate('Name .field'))).to.throw(
      'Syntax Error: Invalid character: " "',
    );
  });
});
