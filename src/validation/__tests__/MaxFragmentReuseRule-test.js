import { expect } from 'chai';
import { describe, it } from 'mocha';

import type { DocumentNode } from '../../language/ast';
import { parse } from '../../language/parser';
import { visit } from '../../language/visitor';

import { buildSchema } from '../../utilities/buildASTSchema';

import { MaxFragmentReuseRule } from '../rules/MaxFragmentReuseRule';
import { NoUndefinedVariablesRule } from '../rules/NoUndefinedVariablesRule';
import { validate } from '../validate';
import type { ValidationRule } from '../ValidationContext';

import { testSchema, withRemainingFragmentWork } from './harness';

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
    rules?: $ReadOnlyArray<ValidationRule>,
  ) {
    const atLimit = validate(schema, document, rules, undefined, {
      maxFragmentReuseWork: work,
    });
    const belowLimit = validate(schema, document, rules, undefined, {
      maxFragmentReuseWork: work - 1,
    });
    expect(atLimit).to.deep.equal([]);
    expect(belowLimit.map((error) => error.message)).to.deep.equal([
      'Maximum fragment reuse exceeded',
    ]);
  }

  function expectDocumentWork(
    document: DocumentNode,
    work: number,
    rules: $ReadOnlyArray<ValidationRule>,
  ) {
    function check(units: number) {
      return validate(
        testSchema,
        document,
        [withRemainingFragmentWork(units), ...rules],
        undefined,
        { maxFragmentReuseWork: 0 },
      );
    }
    expect(check(work)).to.deep.equal([]);
    const errors = check(work - 1);
    expect(errors).to.deep.equal([{ message: 'Validation aborted.' }]);
  }

  it('allows each operation its own fragment reuse budget', () => {
    const schema = buildSchema(`
      type Query { a: Person b: Person }
      type Person { first: String last: String }
    `);
    const doc = parse(`
      query Both { a { ...Name } b { ...Name } }
      fragment Name on Person { first ...Last }
      fragment Last on Person { last }
      query Another { b { ...Name } }
    `);
    // The extra Name expands to first, the Last spread, and last.
    expectReuseWork(schema, doc, 3);
  });

  it('counts skip and include arguments in reused fragments', () => {
    const doc = parse(`
      { left: human { ...Name } right: human { ...Name } }
      fragment Name on Human { __typename @skip(if: false) @include(if: true) }
    `);

    expectReuseWork(testSchema, doc, 5, [MaxFragmentReuseRule]);
  });

  it('counts field argument value nodes in reused fragments', () => {
    const schema = buildSchema(`
      input Filter { ids: [Int] }
      type Query { nested: Query name(filter: Filter): String }
    `);
    const document = parse(`
      query Names($id: Int) { left: nested { ...Names } right: nested { ...Names } }
      fragment Names on Query { ...Label }
      fragment Label on Query { name(filter: { ids: [1, $id] }) }
    `);
    // Reusing Names repeats two selections and four argument value nodes.
    expectReuseWork(schema, document, 6);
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
    expect(
      validate(testSchema, operationAtLimit, [MaxFragmentReuseRule]),
    ).to.deep.equal([]);
    const errors = validate(testSchema, largeOperation);
    expect(errors).to.deep.equal([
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
    const errors = validate(testSchema, doc, undefined, undefined, {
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
      return validate(testSchema, document, undefined, undefined, {
        // $FlowExpectedError[incompatible-call]
        maxFragmentReuseWork: null,
      });
    }
    expect(check(doc)).to.deep.equal([]);
    expect(check(operationAtLimit)).to.deep.equal([]);
    expect(check(largeOperation).map((error) => error.message)).to.deep.equal([
      'Maximum fragment reuse exceeded',
    ]);
  });

  it('skips the limit when custom rules omit MaxFragmentReuseRule', () => {
    expect(validate(testSchema, largeOperation, [])).to.deep.equal([]);
  });

  it('allows written selections and single-use fragments at zero', () => {
    const doc = parse(`
      query Flat { __typename }
      query Nested { first: human { ...Person } second: human { __typename } }
      fragment Person on Human { ...Name }
      fragment Name on Human { name }
    `);
    expect(
      validate(testSchema, doc, [MaxFragmentReuseRule], undefined, {
        maxFragmentReuseWork: 0,
      }),
    ).to.deep.equal([]);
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
      undefined,
      { maxFragmentReuseWork: 3 },
    );
    expect(errors).to.deep.equal([]);
  });

  it('skips cyclic operations and still checks independent operations', () => {
    const cyclic = `
      query Cyclic { ...Paired ...Loop }
      fragment Paired on QueryRoot { human { ...Card } other: human { ...Card } }
      fragment Card on Human { name }
      fragment Loop on QueryRoot { ...Loop }
    `;
    const options = { maxFragmentReuseWork: 0 };
    expect(
      validate(
        testSchema,
        parse(cyclic),
        [MaxFragmentReuseRule],
        undefined,
        options,
      ),
    ).to.deep.equal([]);
    const doc = parse(
      cyclic + 'query Acyclic { human { ...Card } other: human { ...Card } }',
    );
    expect(
      validate(testSchema, doc, [MaxFragmentReuseRule], undefined, options),
    ).to.deep.equal([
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
      undefined,
      { maxFragmentReuseWork: 0 },
    );
    expect(errors).to.deep.equal([]);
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
        undefined,
        { maxFragmentReuseWork: 3 },
      );
      expect(errors).to.deep.equal([]);
    }
  });

  it('counts selections and directives with omitted argument lists', () => {
    const doc = visit(
      parse(
        '{ left: human { ...F } right: human { ...F } } fragment F on Human { a b @skip @custom }',
      ),
      {
        Field(node) {
          if (node.name.value === 'a') {
            return { ...node, directives: undefined };
          }
        },
        Directive(node) {
          return { ...node, arguments: undefined };
        },
      },
    );
    expectReuseWork(testSchema, doc, 4, [MaxFragmentReuseRule]);
  });

  it('disables the limit when maxFragmentReuseWork is Infinity', () => {
    expect(
      validate(testSchema, largeOperation, [MaxFragmentReuseRule], undefined, {
        maxFragmentReuseWork: Infinity,
      }),
    ).to.deep.equal([]);
  });

  it('ignores missing targets but counts the repeated wrapper', () => {
    const doc = parse(`
      { ...Missing ...Missing ...Wrapper ...Wrapper }
      fragment Wrapper on QueryRoot { ...NestedMissing }
    `);
    expectReuseWork(testSchema, doc, 1, [MaxFragmentReuseRule]);
  });

  it('charges the written spread when its target is unknown', () => {
    const doc = parse(`
      { left: human { ...Wrapper } right: human { ...Wrapper } }
      fragment Wrapper on Human { ...NestedMissing }
    `);
    expectReuseWork(testSchema, doc, 1, [MaxFragmentReuseRule]);
  });

  it('reports a cycle even when other spreads in the operation exceed the reuse limit', () => {
    const schema = buildSchema('type Query { a: Query b: Query x: Int }');
    const document = parse(`
      { a { ...Fields } b { ...Fields } ...Loop }
      fragment Fields on Query { x }
      fragment Loop on Query { ...Loop }
    `);
    const errors = validate(schema, document, undefined, undefined, {
      maxFragmentReuseWork: 0,
    });
    expect(errors.map((error) => error.message)).to.deep.equal([
      'Cannot spread fragment "Loop" within itself.',
    ]);
  });

  it('reports a reachable fragment cycle with its spread locations', () => {
    const schema = buildSchema('type Query { name: String }');
    const doc = parse(
      '{ ...A }\nfragment A on Query { ...B }\nfragment B on Query { ...A }',
    );
    const errors = validate(schema, doc);
    expect(errors).to.deep.equal([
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
