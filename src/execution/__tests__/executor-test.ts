import { describe, it } from 'node:test';

import { assert, expect } from 'chai';

import { expectEqualPromisesOrValues } from '../../__testUtils__/expectEqualPromisesOrValues.ts';
import { expectJSON } from '../../__testUtils__/expectJSON.ts';
import { resolveOnNextTick } from '../../__testUtils__/resolveOnNextTick.ts';
import { spyOnMethod } from '../../__testUtils__/spyOn.ts';

import { inspect } from '../../jsutils/inspect.ts';
import type { ObjMap } from '../../jsutils/ObjMap.ts';
import type { PromiseOrValue } from '../../jsutils/PromiseOrValue.ts';
import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';
import { DEFAULT_SUGGESTION_BUDGET } from '../../jsutils/suggestionList.ts';

import type { FieldNode } from '../../language/ast.ts';
import { Kind } from '../../language/kinds.ts';
import { parse } from '../../language/parser.ts';

import type { GraphQLResolveInfo } from '../../type/definition.ts';
import {
  GraphQLInputObjectType,
  GraphQLInterfaceType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLUnionType,
} from '../../type/definition.ts';
import { GraphQLStreamDirective } from '../../type/directives.ts';
import {
  GraphQLBoolean,
  GraphQLInt,
  GraphQLString,
} from '../../type/scalars.ts';
import { GraphQLSchema } from '../../type/schema.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import type { FieldDetailsList } from '../collectFields.ts';
import { createSharedExecutionContext } from '../createSharedExecutionContext.ts';
import {
  execute as executeThrowingOnIncremental,
  executeIgnoringIncremental,
  executeRootSelectionSet,
  executeSync as executeSyncWrappingThrowingOnIncremental,
  experimentalExecuteIncrementally,
  validateExecutionArgs,
} from '../execute.ts';
import type { ExecutionArgs } from '../ExecutionArgs.ts';
import type { ExecutionResult } from '../Executor.ts';
// eslint-disable-next-line import/no-deprecated
import { collectSubfields, Executor, getStreamUsage } from '../Executor.ts';
import { IncrementalExecutor } from '../incremental/IncrementalExecutor.ts';
import { legacyExecuteIncrementally } from '../legacyIncremental/legacyExecuteIncrementally.ts';

function execute(args: ExecutionArgs): PromiseOrValue<ExecutionResult> {
  return expectEqualPromisesOrValues([
    executeThrowingOnIncremental(args),
    executeIgnoringIncremental(args),
    experimentalExecuteIncrementally(args),
    legacyExecuteIncrementally(args),
  ]) as PromiseOrValue<ExecutionResult>;
}

function executeSync(args: ExecutionArgs): ExecutionResult {
  return expectEqualPromisesOrValues([
    executeSyncWrappingThrowingOnIncremental(args),
    executeIgnoringIncremental(args),
    experimentalExecuteIncrementally(args),
    legacyExecuteIncrementally(args),
  ]) as ExecutionResult;
}

describe('Execute: Handles basic execution tasks', () => {
  it('coerces a custom scalar literal for each field invocation', () => {
    let coercions = 0;
    const input = new GraphQLScalarType({
      name: 'Counted',
      coerceInputValue: (value) => value,
      coerceInputLiteral: () => ++coercions,
    });
    const item = new GraphQLObjectType({
      name: 'Item',
      fields: {
        value: {
          type: GraphQLInt,
          args: { n: { type: input } },
          resolve: (_source, { n }) => n,
        },
      },
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: { item: { type: item, resolve: () => ({}) } },
      }),
    });
    const document = parse(`
      { left: item { ...Value } right: item { ...Value } }
      fragment Value on Item { value(n: 1) }
    `);

    expect(
      executeSyncWrappingThrowingOnIncremental({ schema, document }),
    ).to.deep.equal({
      data: { left: { value: 1 }, right: { value: 2 } },
    });
  });

  it('reports a field argument coercion error at each response path', () => {
    const schema = buildSchema(
      'type Query { items: [Query] value(ns: [Int!]): Int }',
    );
    const document = parse('query ($n: Int = 1) { items { value(ns: [$n]) } }');
    const rootValue = { items: [{ value: 1 }, { value: 2 }] };

    const { errors } = executeSyncWrappingThrowingOnIncremental({
      schema,
      document,
      rootValue,
      variableValues: { n: null },
    });
    assert.isDefined(errors);
    expect(errors.map((error) => error.path)).to.deep.equal([
      ['items', 0, 'value'],
      ['items', 1, 'value'],
    ]);
    expect(errors[0].originalError).to.be.instanceOf(Error);
    expect(errors[1].originalError).not.to.equal(errors[0].originalError);

    expect(
      executeSyncWrappingThrowingOnIncremental({ schema, document, rootValue }),
    ).to.deep.equal({
      data: { items: [{ value: 1 }, { value: 2 }] },
    });
  });

  it('uses the concrete field definition for argument defaults', () => {
    const schema = buildSchema(`
      interface Item { value(n: Int): Int }
      type A implements Item { value(n: Int = 1): Int }
      type B implements Item { value(n: Int = 2): Int }
      type Query { items: [Item] }
    `);
    const value = ({ n }: { n: number }) => n;
    const rootValue = {
      items: [
        { __typename: 'A', value },
        { __typename: 'B', value },
      ],
    };
    const document = parse('{ items { value } }');

    expect(executeSync({ schema, document, rootValue })).to.deep.equal({
      data: { items: [{ value: 1 }, { value: 2 }] },
    });
  });

  it('gives each list item its own field argument map', () => {
    const schema = buildSchema(
      'type Query { items: [Query] value(n: Int): Int }',
    );
    const document = parse('{ items { value(n: 10) } }');
    const item = {
      value(args: { n: number }) {
        return ++args.n;
      },
    };
    const rootValue = { items: [item, item] };

    expect(executeSync({ schema, document, rootValue })).to.deep.equal({
      data: { items: [{ value: 11 }, { value: 11 }] },
    });
  });

  it('coerces a list literal per item in each fragment variable scope', () => {
    const schema = buildSchema(
      'type Query { items: [Query] value(ns: [Int]): Int }',
    );
    const item = {
      value({ ns }: { ns: Array<number> }) {
        return ns.shift();
      },
    };
    const document = parse(
      `{ left: items { ...Value(n: 1) } right: items { ...Value(n: 2) } }
       fragment Value($n: Int) on Query { value(ns: [$n]) }`,
      { experimentalFragmentArguments: true },
    );
    const result = executeSyncWrappingThrowingOnIncremental({
      schema,
      document,
      rootValue: { items: [item, item] },
    });
    expect(result).to.deep.equal({
      data: {
        left: [{ value: 1 }, { value: 1 }],
        right: [{ value: 2 }, { value: 2 }],
      },
    });
  });

  it('executes arbitrary code', async () => {
    const data = {
      a: () => 'Apple',
      b: () => 'Banana',
      c: () => 'Cookie',
      d: () => 'Donut',
      e: () => 'Egg',
      f: 'Fish',
      // Called only by DataType::pic static resolver
      pic: (size: number) => 'Pic of size: ' + size,
      deep: () => deepData,
      promise: promiseData,
    };

    const deepData = {
      a: () => 'Already Been Done',
      b: () => 'Boring',
      c: () => ['Contrived', undefined, 'Confusing'],
      deeper: () => [data, null, data],
    };

    function promiseData() {
      return Promise.resolve(data);
    }

    const DataType: GraphQLObjectType = new GraphQLObjectType({
      name: 'DataType',
      fields: () => ({
        a: { type: GraphQLString },
        b: { type: GraphQLString },
        c: { type: GraphQLString },
        d: { type: GraphQLString },
        e: { type: GraphQLString },
        f: { type: GraphQLString },
        pic: {
          args: { size: { type: GraphQLInt } },
          type: GraphQLString,
          resolve: (obj, { size }) => obj.pic(size),
        },
        deep: { type: DeepDataType },
        promise: { type: DataType },
      }),
    });

    const DeepDataType = new GraphQLObjectType({
      name: 'DeepDataType',
      fields: {
        a: { type: GraphQLString },
        b: { type: GraphQLString },
        c: { type: new GraphQLList(GraphQLString) },
        deeper: { type: new GraphQLList(DataType) },
      },
    });

    const document = parse(`
      query ($size: Int) {
        a,
        b,
        x: c
        ...c
        f
        ...on DataType {
          pic(size: $size)
          promise {
            a
          }
        }
        deep {
          a
          b
          c
          deeper {
            a
            b
          }
        }
      }

      fragment c on DataType {
        d
        e
      }
    `);

    const result = await execute({
      schema: new GraphQLSchema({ query: DataType }),
      document,
      rootValue: data,
      variableValues: { size: 100 },
    });

    expect(result).to.deep.equal({
      data: {
        a: 'Apple',
        b: 'Banana',
        x: 'Cookie',
        d: 'Donut',
        e: 'Egg',
        f: 'Fish',
        pic: 'Pic of size: 100',
        promise: { a: 'Apple' },
        deep: {
          a: 'Already Been Done',
          b: 'Boring',
          c: ['Contrived', null, 'Confusing'],
          deeper: [
            { a: 'Apple', b: 'Banana' },
            null,
            { a: 'Apple', b: 'Banana' },
          ],
        },
      },
    });
  });

  it('stores parallel field results in a null-prototype map by default', async () => {
    const result = await executeThrowingOnIncremental({
      schema: buildSchema('type Query { value: Int }'),
      document: parse('{ __proto__: value }'),
      rootValue: { value: Promise.resolve(42) },
    });

    expect(result).to.deep.equal({ data: { ['__proto__']: 42 } });
    expect(Object.getPrototypeOf(result.data)).to.equal(null);
  });

  it('stores parallel field results in the supplied result map', async () => {
    const map: ObjMap<unknown> = Object.create(null);
    const result = await executeThrowingOnIncremental({
      schema: buildSchema('type Query { value: Int }'),
      document: parse('{ __proto__: value }'),
      rootValue: { value: Promise.resolve(42) },
      createResultMap: () => map,
    });

    expect(result).to.deep.equal({ data: { ['__proto__']: 42 } });
    expect(result.data).to.equal(map);
  });

  it('merges parallel fragments', () => {
    const Type: GraphQLObjectType = new GraphQLObjectType({
      name: 'Type',
      fields: () => ({
        a: { type: GraphQLString, resolve: () => 'Apple' },
        b: { type: GraphQLString, resolve: () => 'Banana' },
        c: { type: GraphQLString, resolve: () => 'Cherry' },
        deep: { type: Type, resolve: () => ({}) },
      }),
    });
    const schema = new GraphQLSchema({ query: Type });

    const document = parse(`
      { a, ...FragOne, ...FragTwo }

      fragment FragOne on Type {
        b
        deep { b, deeper: deep { b } }
      }

      fragment FragTwo on Type {
        c
        deep { c, deeper: deep { c } }
      }
    `);

    const result = executeSync({ schema, document });
    expect(result).to.deep.equal({
      data: {
        a: 'Apple',
        b: 'Banana',
        c: 'Cherry',
        deep: {
          b: 'Banana',
          c: 'Cherry',
          deeper: {
            b: 'Banana',
            c: 'Cherry',
          },
        },
      },
    });
  });

  it('executes empty selection sets', () => {
    const Type: GraphQLObjectType = new GraphQLObjectType({
      name: 'Type',
      fields: () => ({
        a: { type: GraphQLString, resolve: () => 'Apple' },
        deep: { type: Type, resolve: () => ({}) },
      }),
    });
    const schema = new GraphQLSchema({ query: Type });

    const document = parse('{ a deep { } ...Frag } fragment Frag on Type { }', {
      allowEmptySelectionSets: true,
    });

    const result = executeSync({ schema, document });
    expect(result).to.deep.equal({ data: { a: 'Apple', deep: {} } });

    const emptyDocument = parse('{ }', {
      allowEmptySelectionSets: true,
    });
    expect(executeSync({ schema, document: emptyDocument })).to.deep.equal({
      data: {},
    });
  });

  it('provides info about current execution state', async () => {
    // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
    const { promise, resolve } = promiseWithResolvers<void>();
    let resolvedInfo: GraphQLResolveInfo | undefined;
    const testType = new GraphQLObjectType({
      name: 'Test',
      fields: {
        test: {
          type: GraphQLString,
          resolve(_val, _args, _ctx, info) {
            resolvedInfo = info;
            return promise;
          },
        },
      },
    });
    const schema = new GraphQLSchema({ query: testType });

    const document = parse('query ($var: String) { result: test }');
    const rootValue = { root: 'val' };
    const variableValues = { var: 'abc' };

    const result = execute({ schema, document, rootValue, variableValues });

    expect(resolvedInfo).to.have.all.keys(
      'fieldName',
      'fieldNodes',
      'returnType',
      'parentType',
      'path',
      'schema',
      'fragments',
      'rootValue',
      'operation',
      'variableValues',
      'getAbortSignal',
      'getAsyncHelpers',
    );
    const asyncHelpers = resolvedInfo?.getAsyncHelpers();
    expect(asyncHelpers).to.have.all.keys('promiseAll', 'track');

    const operation = document.definitions[0];
    assert(operation.kind === Kind.OPERATION_DEFINITION);

    expect(resolvedInfo).to.include({
      fieldName: 'test',
      returnType: GraphQLString,
      parentType: testType,
      schema,
      rootValue,
      operation,
    });

    const field = operation.selectionSet.selections[0];
    expect(resolvedInfo).to.deep.include({
      fieldNodes: [field],
      path: { prev: undefined, key: 'result', typename: 'Test' },
      variableValues: {
        sources: {
          var: {
            signature: {
              name: 'var',
              type: GraphQLString,
              default: undefined,
            },
            value: 'abc',
          },
        },
        coerced: { var: 'abc' },
      },
    });

    const abortSignal = resolvedInfo?.getAbortSignal();
    expect(abortSignal).to.be.instanceOf(AbortSignal);
    expect(resolvedInfo?.getAbortSignal()).to.equal(abortSignal);

    expect(resolvedInfo?.getAsyncHelpers()).to.equal(asyncHelpers);

    const promiseAll = asyncHelpers?.promiseAll;
    expect(promiseAll).to.be.a('function');
    expect(resolvedInfo?.getAsyncHelpers().promiseAll).to.equal(promiseAll);

    const track = asyncHelpers?.track;
    expect(track).to.be.a('function');
    expect(resolvedInfo?.getAsyncHelpers().track).to.equal(track);
    track?.([Promise.resolve()]);

    resolve();

    await result;

    const lateAbortSignal = resolvedInfo?.getAbortSignal();
    expect(lateAbortSignal).to.be.instanceOf(AbortSignal);
    expect(lateAbortSignal?.aborted).to.equal(true);
  });

  it('populates path correctly with complex types', () => {
    let path;
    const someObject = new GraphQLObjectType({
      name: 'SomeObject',
      fields: {
        test: {
          type: GraphQLString,
          resolve(_val, _args, _ctx, info) {
            path = info.path;
          },
        },
      },
    });
    const someUnion = new GraphQLUnionType({
      name: 'SomeUnion',
      types: [someObject],
      resolveType() {
        return 'SomeObject';
      },
    });
    const testType = new GraphQLObjectType({
      name: 'SomeQuery',
      fields: {
        test: {
          type: new GraphQLNonNull(
            new GraphQLList(new GraphQLNonNull(someUnion)),
          ),
        },
      },
    });
    const schema = new GraphQLSchema({ query: testType });
    const rootValue = { test: [{}] };
    const document = parse(`
      query {
        l1: test {
          ... on SomeObject {
            l2: test
          }
        }
      }
    `);

    executeSync({ schema, document, rootValue });

    expect(path).to.deep.equal({
      key: 'l2',
      typename: 'SomeObject',
      prev: {
        key: 0,
        typename: undefined,
        prev: {
          key: 'l1',
          typename: 'SomeQuery',
          prev: undefined,
        },
      },
    });
  });

  it('threads root value context correctly', () => {
    let resolvedRootValue;
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: {
            type: GraphQLString,
            resolve(rootValueArg) {
              resolvedRootValue = rootValueArg;
            },
          },
        },
      }),
    });

    const document = parse('query Example { a }');
    const rootValue = { contextThing: 'thing' };

    executeSync({ schema, document, rootValue });
    expect(resolvedRootValue).to.equal(rootValue);
  });

  it('correctly threads arguments', () => {
    let resolvedArgs;
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          b: {
            args: {
              numArg: { type: GraphQLInt },
              stringArg: { type: GraphQLString },
            },
            type: GraphQLString,
            resolve(_, args) {
              resolvedArgs = args;
            },
          },
        },
      }),
    });

    const document = parse(`
      query Example {
        b(numArg: 123, stringArg: "foo")
      }
    `);

    executeSync({ schema, document });
    expect(resolvedArgs).to.deep.equal({ numArg: 123, stringArg: 'foo' });
  });

  it('nulls out error subtrees', async () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          sync: { type: GraphQLString },
          syncError: { type: GraphQLString },
          syncRawError: { type: GraphQLString },
          syncReturnError: { type: GraphQLString },
          syncReturnErrorList: { type: new GraphQLList(GraphQLString) },
          async: { type: GraphQLString },
          asyncReject: { type: GraphQLString },
          asyncRejectWithExtensions: { type: GraphQLString },
          asyncRawReject: { type: GraphQLString },
          asyncEmptyReject: { type: GraphQLString },
          asyncError: { type: GraphQLString },
          asyncRawError: { type: GraphQLString },
          asyncReturnError: { type: GraphQLString },
          asyncReturnErrorWithExtensions: { type: GraphQLString },
        },
      }),
    });

    const document = parse(`
      {
        sync
        syncError
        syncRawError
        syncReturnError
        syncReturnErrorList
        async
        asyncReject
        asyncRawReject
        asyncEmptyReject
        asyncError
        asyncRawError
        asyncReturnError
        asyncReturnErrorWithExtensions
      }
    `);

    const rootValue = {
      sync() {
        return 'sync';
      },
      syncError() {
        throw new Error('Error getting syncError');
      },
      syncRawError() {
        // eslint-disable-next-line no-throw-literal, @typescript-eslint/only-throw-error
        throw 'Error getting syncRawError';
      },
      syncReturnError() {
        return new Error('Error getting syncReturnError');
      },
      syncReturnErrorList() {
        return [
          'sync0',
          new Error('Error getting syncReturnErrorList1'),
          'sync2',
          new Error('Error getting syncReturnErrorList3'),
        ];
      },
      async() {
        return new Promise((resolve) => resolve('async'));
      },
      asyncReject() {
        return new Promise((_, reject) =>
          reject(new Error('Error getting asyncReject')),
        );
      },
      asyncRawReject() {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject('Error getting asyncRawReject');
      },
      asyncEmptyReject() {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject();
      },
      asyncError() {
        return new Promise(() => {
          throw new Error('Error getting asyncError');
        });
      },
      asyncRawError() {
        return new Promise(() => {
          // eslint-disable-next-line no-throw-literal, @typescript-eslint/only-throw-error
          throw 'Error getting asyncRawError';
        });
      },
      asyncReturnError() {
        return Promise.resolve(new Error('Error getting asyncReturnError'));
      },
      asyncReturnErrorWithExtensions() {
        const error = new Error('Error getting asyncReturnErrorWithExtensions');
        // @ts-expect-error
        error.extensions = { foo: 'bar' };

        return Promise.resolve(error);
      },
    };

    const result = await execute({ schema, document, rootValue });
    expectJSON(result).toDeepEqual({
      data: {
        sync: 'sync',
        syncError: null,
        syncRawError: null,
        syncReturnError: null,
        syncReturnErrorList: ['sync0', null, 'sync2', null],
        async: 'async',
        asyncReject: null,
        asyncRawReject: null,
        asyncEmptyReject: null,
        asyncError: null,
        asyncRawError: null,
        asyncReturnError: null,
        asyncReturnErrorWithExtensions: null,
      },
      errors: [
        {
          message: 'Error getting syncError',
          locations: [{ line: 4, column: 9 }],
          path: ['syncError'],
        },
        {
          message: 'Unexpected error value: "Error getting syncRawError"',
          locations: [{ line: 5, column: 9 }],
          path: ['syncRawError'],
        },
        {
          message: 'Error getting syncReturnError',
          locations: [{ line: 6, column: 9 }],
          path: ['syncReturnError'],
        },
        {
          message: 'Error getting syncReturnErrorList1',
          locations: [{ line: 7, column: 9 }],
          path: ['syncReturnErrorList', 1],
        },
        {
          message: 'Error getting syncReturnErrorList3',
          locations: [{ line: 7, column: 9 }],
          path: ['syncReturnErrorList', 3],
        },
        {
          message: 'Error getting asyncReject',
          locations: [{ line: 9, column: 9 }],
          path: ['asyncReject'],
        },
        {
          message: 'Unexpected error value: "Error getting asyncRawReject"',
          locations: [{ line: 10, column: 9 }],
          path: ['asyncRawReject'],
        },
        {
          message: 'Unexpected error value: undefined',
          locations: [{ line: 11, column: 9 }],
          path: ['asyncEmptyReject'],
        },
        {
          message: 'Error getting asyncError',
          locations: [{ line: 12, column: 9 }],
          path: ['asyncError'],
        },
        {
          message: 'Unexpected error value: "Error getting asyncRawError"',
          locations: [{ line: 13, column: 9 }],
          path: ['asyncRawError'],
        },
        {
          message: 'Error getting asyncReturnError',
          locations: [{ line: 14, column: 9 }],
          path: ['asyncReturnError'],
        },
        {
          message: 'Error getting asyncReturnErrorWithExtensions',
          locations: [{ line: 15, column: 9 }],
          path: ['asyncReturnErrorWithExtensions'],
          extensions: { foo: 'bar' },
        },
      ],
    });
  });

  it('nulls error subtree for promise rejection #1071', async () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          foods: {
            type: new GraphQLList(
              new GraphQLObjectType({
                name: 'Food',
                fields: {
                  name: { type: GraphQLString },
                },
              }),
            ),
            resolve() {
              return Promise.reject(new Error('Oops'));
            },
          },
        },
      }),
    });

    const document = parse(`
      query {
        foods {
          name
        }
      }
    `);

    const result = await execute({ schema, document });

    expectJSON(result).toDeepEqual({
      data: { foods: null },
      errors: [
        {
          locations: [{ column: 9, line: 3 }],
          message: 'Oops',
          path: ['foods'],
        },
      ],
    });
  });

  it('handles sync errors combined with rejections', async () => {
    let isAsyncResolverFinished = false;

    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          syncNullError: {
            type: new GraphQLNonNull(GraphQLString),
            resolve: () => null,
          },
          asyncNullError: {
            type: new GraphQLNonNull(GraphQLString),
            async resolve() {
              await resolveOnNextTick();
              await resolveOnNextTick();
              await resolveOnNextTick();
              isAsyncResolverFinished = true;
              return null;
            },
          },
        },
      }),
    });

    // Order is important here, as the promise has to be created before the synchronous error is thrown
    const document = parse(`
      {
        asyncNullError
        syncNullError
      }
    `);

    const result = execute({ schema, document });

    expectJSON(await result).toDeepEqual({
      data: null,
      errors: [
        {
          message:
            'Cannot return null for non-nullable field Query.syncNullError.',
          locations: [{ line: 4, column: 9 }],
          path: ['syncNullError'],
        },
      ],
    });

    expect(isAsyncResolverFinished).to.equal(false);
    await resolveOnNextTick();
    await resolveOnNextTick();
    await resolveOnNextTick();
    expect(isAsyncResolverFinished).to.equal(true);
  });

  it('handles async bubbling errors combined with non-bubbling errors', async () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          asyncNonNullError: {
            type: new GraphQLNonNull(GraphQLString),
            async resolve() {
              await resolveOnNextTick();
              return null;
            },
          },
          asyncError: {
            type: GraphQLString,
            async resolve() {
              await resolveOnNextTick();
              throw new Error('Oops');
            },
          },
        },
      }),
    });

    // Order is important here, as the nullable error should resolve first
    const document = parse(`
      {
        asyncError
        asyncNonNullError
      }
    `);

    const result = execute({ schema, document });

    expectJSON(await result).toDeepEqual({
      data: null,
      errors: [
        {
          message: 'Oops',
          locations: [{ line: 3, column: 9 }],
          path: ['asyncError'],
        },
        {
          message:
            'Cannot return null for non-nullable field Query.asyncNonNullError.',
          locations: [{ line: 4, column: 9 }],
          path: ['asyncNonNullError'],
        },
      ],
    });
  });

  it('Full response path is included for non-nullable fields', () => {
    const A: GraphQLObjectType = new GraphQLObjectType({
      name: 'A',
      fields: () => ({
        nullableA: {
          type: A,
          resolve: () => ({}),
        },
        nonNullA: {
          type: new GraphQLNonNull(A),
          resolve: () => ({}),
        },
        throws: {
          type: new GraphQLNonNull(GraphQLString),
          resolve: () => {
            throw new Error('Catch me if you can');
          },
        },
      }),
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'query',
        fields: () => ({
          nullableA: {
            type: A,
            resolve: () => ({}),
          },
        }),
      }),
    });

    const document = parse(`
      query {
        nullableA {
          aliasedA: nullableA {
            nonNullA {
              anotherA: nonNullA {
                throws
              }
            }
          }
        }
      }
    `);

    const result = executeSync({ schema, document });
    expectJSON(result).toDeepEqual({
      data: {
        nullableA: {
          aliasedA: null,
        },
      },
      errors: [
        {
          message: 'Catch me if you can',
          locations: [{ line: 7, column: 17 }],
          path: ['nullableA', 'aliasedA', 'nonNullA', 'anotherA', 'throws'],
        },
      ],
    });
  });

  it('uses the inline operation if no operation name is provided', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse('{ a }');
    const rootValue = { a: 'b' };

    const result = executeSync({ schema, document, rootValue });
    expect(result).to.deep.equal({ data: { a: 'b' } });
  });

  it('uses the only operation if no operation name is provided', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse('query Example { a }');
    const rootValue = { a: 'b' };

    const result = executeSync({ schema, document, rootValue });
    expect(result).to.deep.equal({ data: { a: 'b' } });
  });

  it('uses the named operation if operation name is provided', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });

    const document = parse(`
      query Example { first: a }
      query OtherExample { second: a }
    `);
    const rootValue = { a: 'b' };
    const operationName = 'OtherExample';

    const result = executeSync({ schema, document, rootValue, operationName });
    expect(result).to.deep.equal({ data: { second: 'b' } });
  });

  it('provides error if no operation is provided', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse('fragment Example on Type { a }');
    const rootValue = { a: 'b' };

    const result = executeSync({ schema, document, rootValue });
    expectJSON(result).toDeepEqual({
      errors: [{ message: 'Must provide an operation.' }],
    });
  });

  it('errors if no op name is provided with multiple operations', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse(`
      query Example { a }
      query OtherExample { a }
    `);

    const result = executeSync({ schema, document });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Must provide operation name if query contains multiple operations.',
        },
      ],
    });
  });

  it('errors if unknown operation name is provided', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse(`
      query Example { a }
      query OtherExample { a }
    `);
    const operationName = 'UnknownExample';

    const result = executeSync({ schema, document, operationName });
    expectJSON(result).toDeepEqual({
      errors: [{ message: 'Unknown operation named "UnknownExample".' }],
    });
  });

  it('errors if empty string is provided as operation name', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse('{ a }');
    const operationName = '';

    const result = executeSync({ schema, document, operationName });
    expectJSON(result).toDeepEqual({
      errors: [{ message: 'Unknown operation named "".' }],
    });
  });

  it('uses the query schema for queries', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Q',
        fields: {
          a: { type: GraphQLString },
        },
      }),
      mutation: new GraphQLObjectType({
        name: 'M',
        fields: {
          c: { type: GraphQLString },
        },
      }),
      subscription: new GraphQLObjectType({
        name: 'S',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse(`
      query Q { a }
      mutation M { c }
      subscription S { a }
    `);
    const rootValue = { a: 'b', c: 'd' };
    const operationName = 'Q';

    const result = executeSync({ schema, document, rootValue, operationName });
    expect(result).to.deep.equal({ data: { a: 'b' } });
  });

  it('uses the mutation schema for mutations', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Q',
        fields: {
          a: { type: GraphQLString },
        },
      }),
      mutation: new GraphQLObjectType({
        name: 'M',
        fields: {
          c: { type: GraphQLString },
        },
      }),
    });
    const document = parse(`
      query Q { a }
      mutation M { c }
    `);
    const rootValue = { a: 'b', c: 'd' };
    const operationName = 'M';

    const result = executeSync({ schema, document, rootValue, operationName });
    expect(result).to.deep.equal({ data: { c: 'd' } });
  });

  it('uses the subscription schema for subscriptions', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Q',
        fields: {
          a: { type: GraphQLString },
        },
      }),
      subscription: new GraphQLObjectType({
        name: 'S',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse(`
      query Q { a }
      subscription S { a }
    `);
    const rootValue = { a: 'b', c: 'd' };
    const operationName = 'S';

    const result = executeSync({ schema, document, rootValue, operationName });
    expect(result).to.deep.equal({ data: { a: 'b' } });
  });

  it('resolves to an error if schema does not support operation', () => {
    const schema = new GraphQLSchema({ assumeValid: true });

    const document = parse(`
      query Q { __typename }
      mutation M { __typename }
      subscription S { __typename }
    `);

    expectJSON(
      executeSync({ schema, document, operationName: 'Q' }),
    ).toDeepEqual({
      data: null,
      errors: [
        {
          message: 'Schema is not configured to execute query operation.',
          locations: [{ line: 2, column: 7 }],
        },
      ],
    });

    expectJSON(
      executeSync({ schema, document, operationName: 'M' }),
    ).toDeepEqual({
      data: null,
      errors: [
        {
          message: 'Schema is not configured to execute mutation operation.',
          locations: [{ line: 3, column: 7 }],
        },
      ],
    });

    expectJSON(
      executeSync({ schema, document, operationName: 'S' }),
    ).toDeepEqual({
      data: null,
      errors: [
        {
          message:
            'Schema is not configured to execute subscription operation.',
          locations: [{ line: 4, column: 7 }],
        },
      ],
    });
  });

  it('correct field ordering despite execution order', async () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
          b: { type: GraphQLString },
          c: { type: GraphQLString },
          d: { type: GraphQLString },
          e: { type: GraphQLString },
        },
      }),
    });
    const document = parse('{ a, b, c, d, e }');
    const rootValue = {
      a: () => 'a',
      b: () => new Promise((resolve) => resolve('b')),
      c: () => 'c',
      d: () => new Promise((resolve) => resolve('d')),
      e: () => 'e',
    };

    const result = await execute({ schema, document, rootValue });
    expect(result).to.deep.equal({
      data: { a: 'a', b: 'b', c: 'c', d: 'd', e: 'e' },
    });
  });

  it('returns the correct field values when promises resolve in reverse order', async () => {
    const schema = buildSchema(
      'type Query { slow: String, sync: String, fast: String }',
    );
    const slow = promiseWithResolvers<string>();
    const result = execute({
      schema,
      document: parse('{ slow sync fast }'),
      rootValue: {
        slow: slow.promise,
        sync: 'sync',
        fast: Promise.resolve('fast'),
      },
    });

    slow.resolve('slow');
    expectJSON(await result).toDeepEqual({
      data: { slow: 'slow', sync: 'sync', fast: 'fast' },
    });
  });

  it('Avoids recursion', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse(`
      {
        a
        ...Frag
        ...Frag
      }

      fragment Frag on Type {
        a,
        ...Frag
      }
    `);
    const rootValue = { a: 'b' };

    const result = executeSync({ schema, document, rootValue });
    expect(result).to.deep.equal({
      data: { a: 'b' },
    });
  });

  it('ignores missing sub selections on fields', () => {
    const someType = new GraphQLObjectType({
      name: 'SomeType',
      fields: {
        b: { type: GraphQLString },
      },
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          a: { type: someType },
        },
      }),
    });
    const document = parse('{ a }');
    const rootValue = { a: { b: 'c' } };

    const result = executeSync({ schema, document, rootValue });
    expect(result).to.deep.equal({
      data: { a: {} },
    });
  });

  it('does not include illegal fields in output', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Q',
        fields: {
          a: { type: GraphQLString },
        },
      }),
    });
    const document = parse('{ thisIsIllegalDoNotIncludeMe }');

    const result = executeSync({ schema, document });
    expect(result).to.deep.equal({
      data: {},
    });
  });

  it('does not include arguments that were not set', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Type',
        fields: {
          field: {
            type: GraphQLString,
            resolve: (_source, args) => inspect(args),
            args: {
              a: { type: GraphQLBoolean },
              b: { type: GraphQLBoolean },
              c: { type: GraphQLBoolean },
              d: { type: GraphQLInt },
              e: { type: GraphQLInt },
            },
          },
        },
      }),
    });
    const document = parse('{ field(a: true, c: false, e: 0) }');

    const result = executeSync({ schema, document });
    expect(result).to.deep.equal({
      data: {
        field: '{ a: true, c: false, e: 0 }',
      },
    });
  });

  it('fails when an isTypeOf check is not met', async () => {
    class Special {
      value: string;

      constructor(value: string) {
        this.value = value;
      }
    }

    class NotSpecial {
      value: string;

      constructor(value: string) {
        this.value = value;
      }
    }

    const SpecialType = new GraphQLObjectType<Special, { async: boolean }>({
      name: 'SpecialType',
      isTypeOf(obj, context) {
        const result = obj instanceof Special;
        return context.async ? Promise.resolve(result) : result;
      },
      fields: { value: { type: GraphQLString } },
    });

    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          specials: { type: new GraphQLList(SpecialType) },
        },
      }),
    });

    const document = parse('{ specials { value } }');
    const rootValue = {
      specials: [new Special('foo'), new NotSpecial('bar')],
    };

    const result = executeSync({
      schema,
      document,
      rootValue,
      contextValue: { async: false },
    });
    expectJSON(result).toDeepEqual({
      data: {
        specials: [{ value: 'foo' }, null],
      },
      errors: [
        {
          message:
            'Expected value of type "SpecialType" but got: { value: "bar" }.',
          locations: [{ line: 1, column: 3 }],
          path: ['specials', 1],
        },
      ],
    });

    const asyncResult = await execute({
      schema,
      document,
      rootValue,
      contextValue: { async: true },
    });
    expect(asyncResult).to.deep.equal(result);
  });

  it('fails when coerceOutputValue of custom scalar does not return a value', () => {
    const customScalar = new GraphQLScalarType({
      name: 'CustomScalar',
      coerceOutputValue() {
        /* returns nothing */
      },
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          customScalar: {
            type: customScalar,
            resolve: () => 'CUSTOM_VALUE',
          },
        },
      }),
    });

    const result = executeSync({ schema, document: parse('{ customScalar }') });
    expectJSON(result).toDeepEqual({
      data: { customScalar: null },
      errors: [
        {
          message:
            'Expected `CustomScalar.coerceOutputValue("CUSTOM_VALUE")` to return non-nullable value, returned: undefined',
          locations: [{ line: 1, column: 3 }],
          path: ['customScalar'],
        },
      ],
    });
  });

  it('executes ignoring invalid non-executable definitions', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          foo: { type: GraphQLString },
        },
      }),
    });

    const document = parse(`
      { foo }

      type Query { bar: String }
    `);

    const result = executeSync({ schema, document });
    expect(result).to.deep.equal({ data: { foo: null } });
  });

  it('uses a custom field resolver', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          foo: { type: GraphQLString },
        },
      }),
    });
    const document = parse('{ foo }');

    const result = executeSync({
      schema,
      document,
      fieldResolver(_source, _args, _context, info) {
        // For the purposes of test, just return the name of the field!
        return info.fieldName;
      },
    });

    expect(result).to.deep.equal({ data: { foo: 'foo' } });
  });

  it('uses a custom type resolver', () => {
    const document = parse('{ foo { bar } }');

    const fooInterface = new GraphQLInterfaceType({
      name: 'FooInterface',
      fields: {
        bar: { type: GraphQLString },
      },
    });

    const fooObject = new GraphQLObjectType({
      name: 'FooObject',
      interfaces: [fooInterface],
      fields: {
        bar: { type: GraphQLString },
      },
    });

    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          foo: { type: fooInterface },
        },
      }),
      types: [fooObject],
    });

    const rootValue = { foo: { bar: 'bar' } };

    let possibleTypes;
    const result = executeSync({
      schema,
      document,
      rootValue,
      typeResolver(_source, _context, info, abstractType) {
        // Resolver should be able to figure out all possible types on its own
        possibleTypes = info.schema.getPossibleTypes(abstractType);

        return 'FooObject';
      },
    });

    expect(result).to.deep.equal({ data: { foo: { bar: 'bar' } } });
    expect(possibleTypes).to.deep.equal([fooObject]);
  });

  it('uses a different number of max coercion errors', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          dummy: { type: GraphQLString },
        },
      }),
      mutation: new GraphQLObjectType({
        name: 'Mutation',
        fields: {
          updateUser: {
            type: GraphQLString,
            args: {
              data: {
                type: new GraphQLInputObjectType({
                  name: 'User',
                  fields: {
                    email: { type: new GraphQLNonNull(GraphQLString) },
                  },
                }),
              },
            },
          },
        },
      }),
    });

    const document = parse(`
      mutation ($data: User) {
        updateUser(data: $data)
      }
    `);

    const options = {
      maxCoercionErrors: 1,
    };

    const result = executeSync({
      schema,
      document,
      variableValues: {
        data: {
          email: '',
          wrongArg: 'wrong',
          wrongArg2: 'wrong',
          wrongArg3: 'wrong',
        },
      },
      options,
    });

    // Returns at least 2 errors, one for the first 'wrongArg', and one for coercion limit
    expect(result.errors).to.have.lengthOf(options.maxCoercionErrors + 1);

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Variable "$data" has invalid value: Expected value of type "User" not to include unknown field "wrongArg", found: { email: "", wrongArg: "wrong", wrongArg2: "wrong", wrongArg3: "wrong" }.',
          locations: [{ line: 2, column: 17 }],
        },
        {
          message:
            'Too many errors processing variables, error limit reached. Execution aborted.',
        },
      ],
    });
  });

  it('uses the shared subfield collector in incremental child executors', () => {
    const args = validateExecutionArgs({
      schema: buildSchema('type Query { nested: Query, name: String }'),
      document: parse('{ nested { name } }'),
      rootValue: { nested: { name: 'value' } },
    });
    assert('schema' in args);
    const context = createSharedExecutionContext(() => undefined);
    const collector = spyOnMethod(context, 'collectSubfields');
    const parent = new IncrementalExecutor(args, Object.freeze(context));
    const child = parent.getCreateSubExecutor()();

    expect(child.sharedExecutionContext).to.equal(context);
    expectJSON(child.executeRootSelectionSet()).toDeepEqual({
      data: { nested: { name: 'value' } },
    });
    expect(collector.callCount).to.equal(1);
  });

  it('memoizes subfields separately for each execution', () => {
    const schema = buildSchema('type Query { nested: Query, name: String }');
    const document = parse('{ nested { name } }');
    const args = validateExecutionArgs({ schema, document });
    assert('schema' in args);
    const queryType = schema.getQueryType();
    assert(queryType);
    const node = args.operation.selectionSet.selections[0] as FieldNode;
    const fields = [{ node }];
    const parent = new IncrementalExecutor(args);
    const child = parent.getCreateSubExecutor()();
    const other = new IncrementalExecutor(args);

    const collect = (executor: IncrementalExecutor) =>
      executor.sharedExecutionContext.collectSubfields(args, queryType, fields);

    expect(collect(child)).to.equal(collect(parent));
    expect(collect(other)).not.to.equal(collect(parent));
  });

  it('memoizes collectSubfields results', () => {
    const deepType = new GraphQLObjectType({
      name: 'DeepType',
      fields: {
        name: { type: GraphQLString },
      },
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          deep: { type: deepType },
        },
      }),
    });
    const document = parse('{ deep { name } }');
    const validatedExecutionArgs = validateExecutionArgs({
      schema,
      document,
    });

    assert('schema' in validatedExecutionArgs);

    const operation = validatedExecutionArgs.operation;
    const node = operation.selectionSet.selections[0] as FieldNode;

    const fieldDetailsList: FieldDetailsList = [{ node }];

    /* eslint-disable import/no-deprecated */
    const first = collectSubfields(
      validatedExecutionArgs,
      deepType,
      fieldDetailsList,
    );

    const second = collectSubfields(
      validatedExecutionArgs,
      deepType,
      fieldDetailsList,
    );

    expect(second).to.equal(first);

    const third = collectSubfields(validatedExecutionArgs, deepType, [
      { node },
    ]);

    /* eslint-enable import/no-deprecated */
    expect(third).to.not.equal(first);
  });

  it('memoizes the absence of @stream on a field with other directives', () => {
    const args = validateExecutionArgs({
      schema: buildSchema('type Query { items: [Int] }'),
      document: parse('{ items @include(if: true) }'),
    });
    assert('schema' in args);
    const node = args.operation.selectionSet.selections[0];
    assert(node.kind === Kind.FIELD && node.directives);
    const lookup = spyOnMethod(node.directives, 'find');
    const fields = [{ node }];

    expect(getStreamUsage(args, fields)).to.equal(undefined);
    expect(getStreamUsage(args, fields)).to.equal(undefined);
    expect(lookup.callCount).to.equal(1);
  });

  it('observes each promised item once when execution ignores @stream', async () => {
    let observations = 0;
    const promise = Promise.resolve(1);
    const item: PromiseLike<number> = {
      then(onFulfilled, onRejected) {
        ++observations;
        return promise.then(onFulfilled, onRejected);
      },
    };
    const result = await executeIgnoringIncremental({
      schema: buildSchema('type Query { items: [Int] }'),
      document: parse('{ items @stream }'),
      rootValue: { items: [item] },
    });
    expect(result).to.deep.equal({ data: { items: [1] } });
    expect(observations).to.equal(1);
  });

  it('memoizes getStreamUsage results', () => {
    const itemType = new GraphQLObjectType({
      name: 'Item',
      fields: {
        id: { type: GraphQLString },
      },
    });
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          items: { type: new GraphQLList(itemType) },
        },
      }),
      directives: [GraphQLStreamDirective],
    });
    const document = parse('{ items @stream(initialCount: 1) { id } }');
    const validatedExecutionArgs = validateExecutionArgs({
      schema,
      document,
    });

    assert('schema' in validatedExecutionArgs);

    const operation = validatedExecutionArgs.operation;
    const node = operation.selectionSet.selections[0] as FieldNode;

    const fieldDetailsList = [{ node }];
    const first = getStreamUsage(validatedExecutionArgs, fieldDetailsList);

    expect(first).to.not.equal(undefined);

    const second = getStreamUsage(validatedExecutionArgs, fieldDetailsList);

    expect(second).to.equal(first);

    const third = getStreamUsage(validatedExecutionArgs, [{ node }]);

    expect(third).to.not.equal(first);
  });
});

describe('Execute: Suggestion budget', () => {
  const schema = buildSchema(`
    enum Color { RED }
    type Query { nested: Query, color(value: Color): Color }
  `);
  const message =
    'Argument "Query.color(value:)" has invalid value: Value "REDD" does not exist in "Color" enum.';

  it('honors hideSuggestions for root fragment arguments', () => {
    const document = parse(
      `
        { ...F(value: REDD) }
        fragment F($value: Color) on Query { color(value: $value) }
      `,
      { experimentalFragmentArguments: true },
    );
    const result = executeSync({ schema, document, hideSuggestions: true });

    expect(result.errors?.map((error) => error.message)).to.deep.equal([
      'Variable "$value" defined by fragment "F" has invalid value: Value "REDD" does not exist in "Color" enum.',
    ]);
  });

  it('shares the budget with incremental child executors', () => {
    const args = validateExecutionArgs({
      schema,
      document: parse('{ color(value: REDD) }'),
    });
    assert('schema' in args);
    const parent = new IncrementalExecutor(args);
    parent.sharedExecutionContext.suggestionBudget.spend(
      DEFAULT_SUGGESTION_BUDGET,
    );

    const child = parent.getCreateSubExecutor()();
    const result = child.executeRootSelectionSet();
    assert('errors' in result);
    expect(result.errors?.map((error) => error.message)).to.deep.equal([
      message,
    ]);
  });

  it('uses the execution budget for fragment arguments when collecting subfields', () => {
    const args = validateExecutionArgs({
      schema,
      document: parse(
        `
          query {
            nested {
              ...F(value: REDD)
            }
          }
          fragment F($value: Color) on Query {
            color(value: $value)
          }
        `,
        { experimentalFragmentArguments: true },
      ),
      rootValue: { nested: {} },
    });
    assert('schema' in args);
    const executor = new Executor(args);
    executor.sharedExecutionContext.suggestionBudget.spend(
      DEFAULT_SUGGESTION_BUDGET,
    );

    const result = executor.executeRootSelectionSet();
    assert('errors' in result);
    expect(result.errors?.map((error) => error.message)).to.deep.equal([
      'Variable "$value" defined by fragment "F" has invalid value: Value "REDD" does not exist in "Color" enum.',
    ]);
  });

  it('gives overlapping executions of the same validated arguments separate budgets', async () => {
    const args = validateExecutionArgs({
      schema,
      document: parse('{ nested { color(value: REDD) } }'),
      rootValue: { nested: Promise.resolve({}) },
    });
    assert('schema' in args);
    const executor = new Executor(args);
    executor.sharedExecutionContext.suggestionBudget.spend(
      DEFAULT_SUGGESTION_BUDGET,
    );

    const [first, second] = await Promise.all([
      executor.executeRootSelectionSet(),
      executeRootSelectionSet(args),
    ]);

    expect(first.errors?.map((error) => error.message)).to.deep.equal([
      message,
    ]);
    expect(second.errors?.map((error) => error.message)).to.deep.equal([
      message + ' Did you mean the enum value "RED"?',
    ]);
  });
});
