import { describe, it } from 'node:test';

import { assert, expect } from 'chai';

import { expectJSON } from '../../__testUtils__/expectJSON.ts';
import { spyOnMethod } from '../../__testUtils__/spyOn.ts';

import type { DocumentNode } from '../../language/ast.ts';
import { Kind } from '../../language/kinds.ts';
import { parse } from '../../language/parser.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { MaxFragmentReuseRule } from '../rules/MaxFragmentReuseRule.ts';
import { NoUndefinedVariablesRule } from '../rules/NoUndefinedVariablesRule.ts';
import { validate } from '../validate.ts';
import type { ValidationRule } from '../ValidationContext.ts';

import { testSchema, withRemainingFragmentWork } from './harness.ts';

describe('Validate: Max fragment reuse', () => {
  // The first use is free. The other 50 uses cost 1,000 units each.
  const spreads = Array.from(
    { length: 51 },
    (_, i) => `p${i}: human { ...Fields }`,
  ).join(' ');
  const fragment = `fragment Fields on Human { ${'__typename '.repeat(1000)} }`;
  const operationAtLimit = parse(`{ ${spreads} } ${fragment}`);
  const largeOperation = parse(
    `{ ${spreads} left: human { ...One } right: human { ...One } } ${fragment} fragment One on Human { __typename }`,
  );

  function expectReuseWork(
    schema: typeof testSchema,
    document: DocumentNode,
    work: number,
    rules?: ReadonlyArray<ValidationRule>,
  ) {
    const atLimit = validate(schema, document, rules, {
      maxFragmentReuseWork: work,
    });
    const belowLimit = validate(schema, document, rules, {
      maxFragmentReuseWork: work - 1,
    });
    expectJSON(atLimit).toDeepEqual([]);
    expect(belowLimit.map((error) => error.message)).to.deep.equal([
      'Maximum fragment reuse exceeded',
    ]);
  }

  function expectDocumentWork(
    document: DocumentNode,
    work: number,
    rules: ReadonlyArray<ValidationRule>,
  ) {
    function check(units: number) {
      return validate(
        testSchema,
        document,
        [withRemainingFragmentWork(units), ...rules],
        { maxFragmentReuseWork: 0 },
      );
    }
    expectJSON(check(work)).toDeepEqual([]);
    const errors = check(work - 1);
    expectJSON(errors).toDeepEqual([{ message: 'Validation aborted.' }]);
  }

  it('allows each operation its own fragment reuse budget', () => {
    const schema = buildSchema(`
      directive @defer(label: String) on FRAGMENT_SPREAD

      type Query {
        nested: Query
        name: String
      }
    `);
    const document = parse(`
      query Left { nested { ...Card } }
      fragment Card on Query {
        nested {
          ...Name @defer(label: "name")
          ...Name
        }
      }
      query Right { ...Card }
      fragment Name on Query { name }
    `);
    // Each operation uses Card once and Name twice. Only the extra name counts.
    expectJSON(
      validate(schema, document, undefined, { maxFragmentReuseWork: 1 }),
    ).toDeepEqual([]);
    const errors = validate(schema, document, undefined, {
      maxFragmentReuseWork: 0,
    });
    expectJSON(errors).toDeepEqual([
      {
        message: 'Maximum fragment reuse exceeded',
        locations: [{ line: 2, column: 7 }],
      },
      {
        message: 'Maximum fragment reuse exceeded',
        locations: [{ line: 9, column: 7 }],
      },
    ]);
  });

  it('counts skip and include arguments in reused fragments', () => {
    const doc = parse(`
      { left: human { ...Name } right: human { ...Name } }
      fragment Name on Human { __typename @skip(if: false) @include(if: true) @onField }
    `);

    expectReuseWork(testSchema, doc, 6, [MaxFragmentReuseRule]);
  });

  it('counts field and fragment argument value nodes in reused fragments', () => {
    const schema = buildSchema(`
      input Filter { ids: [Int] }
      type Query { nested: Query name(filter: Filter): String }
    `);
    const document = parse(
      `{ left: nested { ...Names } right: nested { ...Names } }
       fragment Names on Query { ...Label(id: 2) }
       fragment Label($id: Int) on Query { name(filter: { ids: [1, $id] }) }`,
      { experimentalFragmentArguments: true },
    );
    // Reusing Names repeats two selections and five argument value nodes.
    expectReuseWork(schema, document, 7);
  });

  it('counts empty lists and objects in reused arguments', () => {
    const schema = buildSchema(`
      input Filter { ids: [Int] }
      type Query { name(filters: [Filter]): String }
    `);
    const document = parse(`
      { ...Names ...Names }
      fragment Names on Query { name(filters: [{}, { ids: [] }]) }
    `);
    // One field, two lists, and two objects.
    expectReuseWork(schema, document, 5);
  });

  it('allows 50,000 units of fragment reuse and rejects 50,001 by default', () => {
    expectJSON(
      validate(testSchema, operationAtLimit, [MaxFragmentReuseRule]),
    ).toDeepEqual([]);
    const errors = validate(testSchema, largeOperation);
    expectJSON(errors).toDeepEqual([
      {
        message: 'Maximum fragment reuse exceeded',
        locations: [{ line: 1, column: 1 }],
      },
    ]);
  });

  it('continues validating after reporting excessive fragment reuse', () => {
    const doc = parse(`
      query First { ...Name ...Name }
      query Second { ...Name ...Name }
      query Third { ...Missing }
      fragment Name on QueryRoot { __typename }
    `);
    const errors = validate(testSchema, doc, undefined, {
      maxFragmentReuseWork: 0,
    });
    expect(errors.map((error) => error.message)).to.deep.equal([
      'Maximum fragment reuse exceeded',
      'Maximum fragment reuse exceeded',
      'Unknown fragment "Missing".',
    ]);
  });

  it('uses the default limit when maxFragmentReuseWork is null', () => {
    const doc = parse(
      '{ ...Name ...Name } fragment Name on QueryRoot { __typename }',
    );
    function check(document: DocumentNode) {
      return validate(testSchema, document, undefined, {
        // @ts-expect-error (null is not part of the typed option)
        maxFragmentReuseWork: null,
      });
    }
    expectJSON(check(doc)).toDeepEqual([]);
    expectJSON(check(operationAtLimit)).toDeepEqual([]);
    expect(check(largeOperation).map((error) => error.message)).to.deep.equal([
      'Maximum fragment reuse exceeded',
    ]);
  });

  it('skips the limit when custom rules omit MaxFragmentReuseRule', () => {
    expectJSON(validate(testSchema, largeOperation, [])).toDeepEqual([]);
  });

  it('allows written selections and single-use fragments at zero', () => {
    const doc = parse(`
      query Flat { __typename }
      query Nested { first: human { ...Person } second: human { __typename } }
      fragment Person on Human { ...Name }
      fragment Name on Human { name }
    `);
    expectJSON(
      validate(testSchema, doc, [MaxFragmentReuseRule], {
        maxFragmentReuseWork: 0,
      }),
    ).toDeepEqual([]);
  });

  it('counts a shared descendant through both parents', () => {
    const doc = parse(`
      query Alone { ...Left }
      query Together { ...Left ...Right }
      fragment Left on QueryRoot { ...Shared }
      fragment Right on QueryRoot { ...Shared }
      fragment Shared on QueryRoot { __typename }
    `);
    expectReuseWork(testSchema, doc, 1);
  });

  it('counts repeated spreads even when their fields merge', () => {
    const doc = parse(`
      { human { ...Name ...Name } ... on QueryRoot { human { ...Name } } }
      fragment Name on Human { name }
    `);
    expectReuseWork(testSchema, doc, 2);
  });

  it('counts defer arguments inside a reused fragment', () => {
    const doc = parse(`
      { ...Card ...Card }
      fragment Card on QueryRoot {
        ... on QueryRoot @defer(if: true, label: "name") { __typename }
      }
    `);
    // Two selections, one directive and its two arguments.
    expectReuseWork(testSchema, doc, 5, [MaxFragmentReuseRule]);
  });

  it('counts repeated spreads with and without @defer', () => {
    const doc = parse(`
      { ... @defer { ...Name ...Name } ...Name @defer(if: false) ...Name }
      fragment Name on QueryRoot { __typename }
    `);
    expectReuseWork(testSchema, doc, 3, [MaxFragmentReuseRule]);
  });

  it('counts a variable defer even when the variable defaults to false', () => {
    const doc = parse(`
      query Example($later: Boolean = false) {
        ...Name
        ...Name @defer(if: $later)
        ...Name @defer(if: false)
      }
      fragment Name on QueryRoot { __typename }
    `);
    expectReuseWork(testSchema, doc, 2, [MaxFragmentReuseRule]);
  });

  it('charges for rereading nested names across fragment groups', () => {
    const doc = parse(`
      query First { ...Card }
      query Second { ...Card ...Other }
      fragment Card on QueryRoot { ...Name }
      fragment Other on QueryRoot { __typename }
      fragment Name on QueryRoot { __typename }
    `);
    // Only the second group pays for reading Card's fragment names.
    expectDocumentWork(doc, 1, [MaxFragmentReuseRule]);
  });

  it('charges for scanning the same fragment list across rules', () => {
    const doc = parse(`
      { ...Card }
      fragment Card on QueryRoot { ...Name }
      fragment Name on QueryRoot { __typename }
    `);
    // The reuse rule and the variable rule both read [Card, Name].
    expectDocumentWork(doc, 2, [
      MaxFragmentReuseRule,
      NoUndefinedVariablesRule,
    ]);
  });

  it('skips first-use deductions when all expansions fit the limit', () => {
    const doc = parse(`
      query First { human { ...Card } }
      query Second { human { ...Card ...Unknown } }
      fragment Card on Human { name ...Detail }
      fragment Detail on Human { __typename }
    `);
    const errors = validate(
      testSchema,
      doc,
      [withRemainingFragmentWork(0), MaxFragmentReuseRule],
      {
        maxFragmentReuseWork: 3,
      },
    );
    expectJSON(errors).toDeepEqual([]);
  });

  it('skips cyclic operations and still checks independent operations', () => {
    const cyclic = `
      query Cyclic { ...Paired ...Loop }
      fragment Paired on QueryRoot { human { ...Card } other: human { ...Card } }
      fragment Card on Human { name }
      fragment Loop on QueryRoot { ...Loop }
    `;
    const options = { maxFragmentReuseWork: 0 };
    expectJSON(
      validate(testSchema, parse(cyclic), [MaxFragmentReuseRule], options),
    ).toDeepEqual([]);
    const doc = parse(
      cyclic + 'query Acyclic { human { ...Card } other: human { ...Card } }',
    );
    expectJSON(
      validate(testSchema, doc, [MaxFragmentReuseRule], options),
    ).toDeepEqual([
      {
        message: 'Maximum fragment reuse exceeded',
        locations: [{ line: 6, column: 5 }],
      },
    ]);
  });

  it('shares first-use weights for identical root fragment names', () => {
    const doc = parse(`
      query First { ...Card ...Unknown }
      query Second { ...Unknown ...Card }
      fragment Card on QueryRoot { ...Name }
      fragment Name on QueryRoot { __typename }
    `);
    const errors = validate(
      testSchema,
      doc,
      [withRemainingFragmentWork(0), MaxFragmentReuseRule],
      {
        maxFragmentReuseWork: 0,
      },
    );
    expectJSON(errors).toDeepEqual([]);
  });

  it('counts each operation independently of operation order', () => {
    const once = 'query Once { human { ...Card } }';
    const twice = 'query Twice { a: human { ...Card } b: human { ...Card } }';
    const fragments = `
      fragment Card on Human { name ...Detail }
      fragment Detail on Human { __typename }
    `;
    for (const operations of [
      [once, twice],
      [twice, once],
    ]) {
      const doc = parse([...operations, fragments].join(' '));
      const errors = validate(
        testSchema,
        doc,
        [withRemainingFragmentWork(0), MaxFragmentReuseRule],
        {
          maxFragmentReuseWork: 3,
        },
      );
      expectJSON(errors).toDeepEqual([]);
    }
  });

  it('disables the limit when maxFragmentReuseWork is Infinity', () => {
    expectJSON(
      validate(testSchema, largeOperation, [MaxFragmentReuseRule], {
        maxFragmentReuseWork: Infinity,
      }),
    ).toDeepEqual([]);
  });

  it('counts shared selections without looking up defer directives', () => {
    const doc = parse(`
      fragment Card on Human {
        ... on Human @defer { name }
        ...Name @include(if: true)
      }
      fragment Name on Human { name }
      query First { human { ...Card } }
      query Second { human { ...Card } }
    `);
    const card = doc.definitions[0];
    assert(card.kind === Kind.FRAGMENT_DEFINITION);
    const [inline, spread] = card.selectionSet.selections;
    assert(inline.directives && spread.directives);
    const inlineLookup = spyOnMethod(inline.directives, 'find');
    const spreadLookup = spyOnMethod(spread.directives, 'find');

    expectJSON(
      validate(testSchema, doc, [MaxFragmentReuseRule], {
        maxFragmentReuseWork: 0,
      }),
    ).toDeepEqual([]);
    expect(inlineLookup.callCount).to.equal(0);
    expect(spreadLookup.callCount).to.equal(0);
  });

  it('reports a reachable fragment cycle with its spread locations', () => {
    const schema = buildSchema('type Query { name: String }');
    const doc = parse(
      '{ ...A }\nfragment A on Query { ...B }\nfragment B on Query { ...A }',
    );
    const errors = validate(schema, doc);
    expectJSON(errors).toDeepEqual([
      {
        message: 'Cannot spread fragment "A" within itself via "B".',
        locations: [
          { line: 2, column: 23 },
          { line: 3, column: 23 },
        ],
      },
    ]);
  });
});
