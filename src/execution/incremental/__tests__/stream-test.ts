import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { assert, expect } from 'chai';

import { expectEqualPromisesOrValues } from '../../../__testUtils__/expectEqualPromisesOrValues.ts';
import { expectJSON } from '../../../__testUtils__/expectJSON.ts';
import { expectPromise } from '../../../__testUtils__/expectPromise.ts';
import { expectToThrow } from '../../../__testUtils__/expectToThrow.ts';
import { resolveOnNextTick } from '../../../__testUtils__/resolveOnNextTick.ts';
import { spyOn, spyOnMethod } from '../../../__testUtils__/spyOn.ts';
import { withAsyncUsing } from '../../../__testUtils__/withAsyncUsing.ts';

import type { PromiseOrValue } from '../../../jsutils/PromiseOrValue.ts';
import { promiseWithResolvers } from '../../../jsutils/promiseWithResolvers.ts';

import type { DocumentNode } from '../../../language/ast.ts';
import { parse } from '../../../language/parser.ts';

import {
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
} from '../../../type/definition.ts';
import { GraphQLID, GraphQLString } from '../../../type/scalars.ts';
import { GraphQLSchema } from '../../../type/schema.ts';

import { buildSchema } from '../../../utilities/buildASTSchema.ts';

import { AbortedGraphQLExecutionError } from '../../AbortedGraphQLExecutionError.ts';
import { experimentalExecuteIncrementally } from '../../execute.ts';
import type { ExecutionHooks } from '../../ExecutionArgs.ts';

import type {
  InitialIncrementalExecutionResult,
  SubsequentIncrementalExecutionResult,
} from '../IncrementalExecutor.ts';

const friendType = new GraphQLObjectType({
  fields: {
    id: { type: GraphQLID },
    name: { type: GraphQLString },
    nonNullName: { type: new GraphQLNonNull(GraphQLString) },
  },
  name: 'Friend',
});

const friends = [
  { name: 'Luke', id: 1 },
  { name: 'Han', id: 2 },
  { name: 'Leia', id: 3 },
];

function delayedReject(message: string): Promise<never> {
  return (async () => {
    await resolveOnNextTick();
    await resolveOnNextTick();
    throw new Error(message);
  })();
}

const query = new GraphQLObjectType({
  fields: {
    scalarList: {
      type: new GraphQLList(GraphQLString),
    },
    scalarListList: {
      type: new GraphQLList(new GraphQLList(GraphQLString)),
    },
    friendList: {
      type: new GraphQLList(friendType),
    },
    nonNullFriendList: {
      type: new GraphQLList(new GraphQLNonNull(friendType)),
    },
    nestedObject: {
      type: new GraphQLObjectType({
        name: 'NestedObject',
        fields: {
          scalarField: {
            type: GraphQLString,
          },
          nonNullScalarField: {
            type: new GraphQLNonNull(GraphQLString),
          },
          nestedFriendList: { type: new GraphQLList(friendType) },
          deeperNestedObject: {
            type: new GraphQLObjectType({
              name: 'DeeperNestedObject',
              fields: {
                nonNullScalarField: {
                  type: new GraphQLNonNull(GraphQLString),
                },
                deeperNestedFriendList: { type: new GraphQLList(friendType) },
              },
            }),
          },
        },
      }),
    },
  },
  name: 'Query',
});

const schema = new GraphQLSchema({ query });

const cancellationSchema = buildSchema(`
  type Todo {
    id: ID
    items: [String]
    author: User
  }

  type User {
    id: ID
    name: String
  }

  type Query {
    todo: Todo
    nonNullableTodo: Todo!
    blocker: String
    scalarList: [String]
    slowScalarList: [String]
  }

  type Mutation {
    foo: String
    bar: String
  }

  type Subscription {
    foo: String
  }
`);

const cancelStreamSchema = buildSchema(`
  type CancelStreamUser {
    id: String
  }

  type CancelStreamTodo {
    id: String
    items: [String]
    author: CancelStreamUser
  }

  type Query {
    todos: [CancelStreamTodo]
  }
`);

async function complete(
  document: DocumentNode,
  rootValue: unknown = {},
  enableEarlyExecution = false,
) {
  const result = await experimentalExecuteIncrementally({
    schema,
    document,
    rootValue,
    enableEarlyExecution,
  });

  if ('initialResult' in result) {
    const results: Array<
      InitialIncrementalExecutionResult | SubsequentIncrementalExecutionResult
    > = [result.initialResult];
    for await (const patch of result.subsequentResults) {
      results.push(patch);
    }
    return results;
  }
  return result;
}

async function completeAsync(
  document: DocumentNode,
  numCalls: number,
  rootValue: unknown = {},
) {
  const result = await experimentalExecuteIncrementally({
    schema,
    document,
    rootValue,
  });

  assert('initialResult' in result);

  const iterator = result.subsequentResults[Symbol.asyncIterator]();

  const promises: Array<
    PromiseOrValue<
      IteratorResult<
        InitialIncrementalExecutionResult | SubsequentIncrementalExecutionResult
      >
    >
  > = [{ done: false, value: result.initialResult }];
  for (let i = 0; i < numCalls; i++) {
    promises.push(iterator.next());
  }
  // eslint-disable-next-line @typescript-eslint/await-thenable
  return Promise.all(promises);
}

async function cancelStreamDuringPull(hooks: ExecutionHooks = {}) {
  const started = promiseWithResolvers<undefined>();
  const pending = promiseWithResolvers<IteratorResult<unknown>>();
  const result = await experimentalExecuteIncrementally({
    schema,
    document: parse('{ scalarList @stream }'),
    rootValue: {
      scalarList: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              started.resolve(undefined);
              return pending.promise;
            },
          };
        },
      },
    },
    enableEarlyExecution: true,
    hooks,
  });
  assert('initialResult' in result);
  await started.promise;
  await result.subsequentResults.return();
  return pending;
}

async function completeStreamWithStoredPromises(enableEarlyExecution: boolean) {
  const item = promiseWithResolvers<string>();
  const initialItem = promiseWithResolvers<Array<string>>();
  const row = promiseWithResolvers<Array<string>>();
  const result = complete(
    parse('{ scalarListList @stream(initialCount: 1) }'),
    {
      scalarListList: [
        initialItem.promise,
        // Fill the eager queue before either promised row is pulled.
        ...Array<null>(100).fill(null),
        row.promise,
        Promise.resolve(new Set([item.promise]).values()),
      ].values(),
    },
    enableEarlyExecution,
  );
  await resolveOnNextTick();
  row.reject(new Error('stored row'));
  item.reject(new Error('stored item'));
  await setImmediate();
  initialItem.resolve(['first']);
  return result;
}

function completeStreamWithIterationError(initialCount: number) {
  const document = parse(
    `{ scalarList @stream(initialCount: ${initialCount}) }`,
  );
  const rootValue = {
    *scalarList() {
      yield 'first';
      throw new Error('iteration failed');
    },
  };
  return expectEqualPromisesOrValues([
    complete(document, rootValue),
    complete(document, rootValue, true),
  ]);
}

describe('Execute: stream directive', () => {
  it('Can stream a list field', async () => {
    const document = parse('{ scalarList @stream(initialCount: 1) }');
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarList: ['apple'],
        },
        pending: [{ id: '0', path: ['scalarList'] }],
        hasNext: true,
      },
      {
        incremental: [{ items: ['banana', 'coconut'], id: '0' }],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Does not call `return` on an exhausted sync iterator', async () => {
    const document = parse('{ scalarList @stream(initialCount: 1) }');
    let index = 0;
    const values = ['apple', 'banana', 'coconut'];
    const scalarList = {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        const value = values[index++];
        if (value === undefined) {
          return { done: true, value: undefined };
        }
        return { done: false, value };
      },
      return() {
        throw new Error('ignored return error');
      },
    };
    const returnSpy = spyOnMethod(scalarList, 'return');
    const result = await complete(document, { scalarList });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarList: ['apple'],
        },
        pending: [{ id: '0', path: ['scalarList'] }],
        hasNext: true,
      },
      {
        incremental: [{ items: ['banana', 'coconut'], id: '0' }],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
    expect(returnSpy.callCount).to.equal(0);
    expect(index).to.equal(4);
  });
  it('Can use default value of initialCount', async () => {
    const document = parse('{ scalarList @stream }');
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarList: [],
        },
        pending: [{ id: '0', path: ['scalarList'] }],
        hasNext: true,
      },
      {
        incremental: [{ items: ['apple', 'banana', 'coconut'], id: '0' }],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Negative values of initialCount throw field errors', async () => {
    const document = parse('{ scalarList @stream(initialCount: -2) }');
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'initialCount must be a positive integer',
          locations: [
            {
              line: 1,
              column: 3,
            },
          ],
          path: ['scalarList'],
        },
      ],
      data: {
        scalarList: null,
      },
    });
  });
  it('preserves the stream directive error if acquiring the unused iterator throws', async () => {
    const document = parse('{ scalarList @stream(initialCount: -1) }');
    const result = await complete(document, {
      scalarList: {
        [Symbol.iterator]() {
          throw new Error('cannot open iterator');
        },
      },
    });
    expectJSON(result).toDeepEqual({
      data: { scalarList: null },
      errors: [
        {
          message: 'initialCount must be a positive integer',
          locations: [{ line: 1, column: 3 }],
          path: ['scalarList'],
        },
      ],
    });
  });

  it('observes stored items when stream setup fails', async () => {
    const item = Promise.reject(new Error('discarded item'));
    const result = await complete(
      parse('{ scalarList @stream(initialCount: -1) }'),
      { scalarList: [item] },
    );
    expectJSON(result).toDeepEqual({
      data: { scalarList: null },
      errors: [
        {
          message: 'initialCount must be a positive integer',
          locations: [{ line: 1, column: 3 }],
          path: ['scalarList'],
        },
      ],
    });
    await setImmediate();
  });

  it('Returns label from stream directive', async () => {
    const document = parse(
      '{ scalarList @stream(initialCount: 1, label: "scalar-stream") }',
    );
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarList: ['apple'],
        },
        pending: [{ id: '0', path: ['scalarList'], label: 'scalar-stream' }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: ['banana', 'coconut'],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Treats null stream label the same as no label', async () => {
    const document = parse(
      '{ scalarList @stream(initialCount: 1, label: null) }',
    );
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarList: ['apple'],
        },
        pending: [{ id: '0', path: ['scalarList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: ['banana', 'coconut'],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can disable @stream using if argument', async () => {
    const document = parse(
      '{ scalarList @stream(initialCount: 0, if: false) }',
    );
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual({
      data: { scalarList: ['apple', 'banana', 'coconut'] },
    });
  });
  it('Does not disable stream with null if argument', async () => {
    const document = parse(
      'query ($shouldStream: Boolean) { scalarList @stream(initialCount: 2, if: $shouldStream) }',
    );
    const result = await complete(document, {
      scalarList: () => ['apple', 'banana', 'coconut'],
    });
    expectJSON(result).toDeepEqual([
      {
        data: { scalarList: ['apple', 'banana'] },
        pending: [{ id: '0', path: ['scalarList'] }],
        hasNext: true,
      },
      {
        incremental: [{ items: ['coconut'], id: '0' }],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can stream multi-dimensional lists', async () => {
    const document = parse('{ scalarListList @stream(initialCount: 1) }');
    const result = await complete(document, {
      scalarListList: () => [
        ['apple', 'apple', 'apple'],
        ['banana', 'banana', 'banana'],
        ['coconut', 'coconut', 'coconut'],
      ],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarListList: [['apple', 'apple', 'apple']],
        },
        pending: [{ id: '0', path: ['scalarListList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [
              ['banana', 'banana', 'banana'],
              ['coconut', 'coconut', 'coconut'],
            ],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can stream a field that returns a list of promises', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 2) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      friendList: () => friends.map((f) => Promise.resolve(f)),
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [
            {
              name: 'Luke',
              id: '1',
            },
            {
              name: 'Han',
              id: '2',
            },
          ],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [
              {
                name: 'Leia',
                id: '3',
              },
            ],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can stream in correct order with lists of promises', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      friendList: () => friends.map((f) => Promise.resolve(f)),
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Luke', id: '1' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Han', id: '2' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Leia', id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  describe('stored promises that reject before stream delivery', () => {
    const expected = [
      {
        data: { scalarListList: [['first']] },
        hasNext: true,
        pending: [{ id: '0', path: ['scalarListList'] }],
      },
      {
        incremental: [{ id: '0', items: Array<null>(100).fill(null) }],
        hasNext: true,
      },
      {
        incremental: [
          {
            id: '0',
            items: [null],
            errors: [
              {
                message: 'stored row',
                locations: [{ line: 1, column: 3 }],
                path: ['scalarListList', 101],
              },
            ],
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            id: '0',
            items: [[null]],
            errors: [
              {
                message: 'stored item',
                locations: [{ line: 1, column: 3 }],
                path: ['scalarListList', 102, 0],
              },
            ],
          },
        ],
        hasNext: false,
        completed: [{ id: '0' }],
      },
    ];

    it('reports errors at their item positions during lazy execution', async () => {
      expectJSON(await completeStreamWithStoredPromises(false)).toDeepEqual(
        expected,
      );
    });

    it('reports errors at their item positions during early execution', async () => {
      expectJSON(await completeStreamWithStoredPromises(true)).toDeepEqual(
        expected,
      );
    });
  });

  it('acquires a nested async iterator when its row is discarded', async () => {
    const row = Object.assign([1], {
      async *[Symbol.asyncIterator]() {
        yield await Promise.resolve('item');
      },
    });
    const acquired = spyOnMethod(row, Symbol.asyncIterator);
    const response = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ scalarListList @stream }'),
      rootValue: { scalarListList: [row] },
    });
    assert('initialResult' in response);
    expect(acquired.callCount).to.equal(0);
    await response.subsequentResults.return();
    expect(acquired.callCount).to.equal(1);
  });

  it('reports an iterator acquisition error at its row and delivers the next row', async () => {
    const row = {
      [Symbol.iterator]() {
        throw new Error('cannot read row');
      },
    };
    const result = await complete(parse('{ scalarListList @stream }'), {
      scalarListList: [row, ['next']],
    });
    expectJSON(result).toDeepEqual([
      {
        data: { scalarListList: [] },
        pending: [{ id: '0', path: ['scalarListList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            id: '0',
            items: [null, ['next']],
            errors: [
              {
                message: 'cannot read row',
                locations: [{ line: 1, column: 3 }],
                path: ['scalarListList', 0],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });

  it('starts completing each initial item before reading the next', async () => {
    const events: Array<string> = [];
    const result = await complete(
      parse('{ friendList @stream(initialCount: 3) { name } }'),
      {
        *friendList() {
          for (const name of ['Luke', 'Leia']) {
            events.push('read ' + name);
            yield {
              name() {
                events.push('resolve ' + name);
                return name;
              },
            };
          }
        },
      },
    );
    expectJSON(result).toDeepEqual({
      data: { friendList: [{ name: 'Luke' }, { name: 'Leia' }] },
    });
    expect(events).to.deep.equal([
      'read Luke',
      'resolve Luke',
      'read Leia',
      'resolve Leia',
    ]);
  });

  it('preserves a returned Error when completing a list row', async () => {
    const document = parse('{ scalarListList @stream }');
    const error = Object.assign(new Error('row unavailable'), {
      [Symbol.iterator]: () => ['detail'].values(),
    });
    const result = await expectEqualPromisesOrValues([
      complete(document, { scalarListList: [error] }),
      complete(document, { scalarListList: [Promise.resolve(error)] }),
    ]);
    expectJSON(result).toDeepEqual([
      {
        data: { scalarListList: [] },
        pending: [{ id: '0', path: ['scalarListList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            id: '0',
            items: [null],
            errors: [
              {
                message: 'row unavailable',
                locations: [{ line: 1, column: 3 }],
                path: ['scalarListList', 0],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });

  it('reports a non-iterable value at its row', async () => {
    const result = await complete(parse('{ scalarListList @stream }'), {
      scalarListList: [Object.create(null)],
    });
    expectJSON(result).toDeepEqual([
      {
        data: { scalarListList: [] },
        pending: [{ id: '0', path: ['scalarListList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            id: '0',
            items: [null],
            errors: [
              {
                message:
                  'Expected Iterable, but did not find one for field "Query.scalarListList".',
                locations: [{ line: 1, column: 3 }],
                path: ['scalarListList', 0],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });

  it('waits for a stream item when observing it aborts execution', async () => {
    const controller = new AbortController();
    const pending = promiseWithResolvers<string>();
    const finished = spyOn(() => undefined);
    const item: PromiseLike<string> = {
      then(onFulfilled, onRejected) {
        controller.abort();
        return pending.promise.then(onFulfilled, onRejected);
      },
    };
    expect(() =>
      experimentalExecuteIncrementally({
        schema,
        document: parse('{ scalarList @stream }'),
        rootValue: { scalarList: [item] },
        abortSignal: controller.signal,
        hooks: { asyncWorkFinished: finished },
      }),
    ).to.throw('This operation was aborted');
    await setImmediate();
    expect(finished.callCount).to.equal(0);
    pending.resolve('item');
    await setImmediate();
    expect(finished.callCount).to.equal(1);
  });

  it('closes buffered rows when the synchronous stream source aborts execution', async () => {
    const controller = new AbortController();
    async function* values() {
      yield await Promise.resolve('later');
    }
    const row = values();
    const returned = spyOnMethod(row, 'return');
    const error = expectToThrow(() =>
      experimentalExecuteIncrementally({
        schema,
        document: parse('{ scalarListList @stream(initialCount: 1) }'),
        rootValue: {
          *scalarListList() {
            yield ['initial'];
            controller.abort();
            yield row;
          },
        },
        abortSignal: controller.signal,
      }),
    );
    assert(error instanceof AbortedGraphQLExecutionError);
    expectJSON(await error.abortedResult).toDeepEqual({
      data: { scalarListList: [['initial']] },
    });
    expect(returned.callCount).to.equal(1);
  });

  it('finishes incremental execution once when the consumer returns after the final payload', async () => {
    let finishes = 0;
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ scalarList @stream }'),
      rootValue: { scalarList: ['item'] },
      hooks: {
        asyncWorkFinished() {
          ++finishes;
        },
      },
    });
    assert('initialResult' in result);
    for await (const patch of result.subsequentResults) {
      if (!patch.hasNext) {
        break;
      }
    }
    await resolveOnNextTick();
    expect(finishes).to.equal(1);
  });

  it('finishes incremental execution when the caller aborts before publication', async () => {
    const controller = new AbortController();
    const finished = promiseWithResolvers<undefined>();
    expect(() =>
      experimentalExecuteIncrementally({
        schema: cancellationSchema,
        document: parse('{ scalarList @stream blocker }'),
        rootValue: {
          scalarList: ['item'],
          blocker() {
            controller.abort(new Error('caller stopped'));
          },
        },
        abortSignal: controller.signal,
        hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
      }),
    ).to.throw('caller stopped');
    await finished.promise;
  });

  it('reads the finite synchronous source before its stream is cancelled', async () => {
    let pulls = 0;
    const source = {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        ++pulls;
        return pulls <= 3
          ? { done: false, value: 'item' }
          : { done: true, value: undefined };
      },
    };
    const response = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ scalarList @stream(initialCount: 1) }'),
      rootValue: { scalarList: source },
    });
    assert('initialResult' in response);
    expect(pulls).to.equal(4);
    await response.subsequentResults.return();
    expect(pulls).to.equal(4);
  });

  it('closes the producer after an early non-null item fails while the next pull is pending', async () => {
    const pending = promiseWithResolvers<IteratorResult<unknown>>();
    const secondPull = promiseWithResolvers<undefined>();
    const item = promiseWithResolvers<unknown>();
    let pulls = 0;
    const source = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (++pulls === 1) {
          return Promise.resolve({ done: false, value: item.promise });
        }
        secondPull.resolve(undefined);
        return pending.promise;
      },
      return() {
        return Promise.resolve({ done: true, value: undefined });
      },
    };
    const returned = spyOnMethod(source, 'return');
    const response = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ nonNullFriendList @stream { name } }'),
      rootValue: { nonNullFriendList: source },
      enableEarlyExecution: true,
    });
    assert('initialResult' in response);
    const patch = response.subsequentResults.next();
    await secondPull.promise;
    item.reject(new Error('item failed'));
    expectJSON(await patch).toDeepEqual({
      done: false,
      value: {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'item failed',
                locations: [{ line: 1, column: 3 }],
                path: ['nonNullFriendList', 0],
              },
            ],
          },
        ],
        hasNext: false,
      },
    });
    expect(returned.callCount).to.equal(1);
    pending.resolve({ done: true, value: undefined });
  });

  it('waits for an outstanding stream pull and the item it yields after cancellation', async () => {
    const finished = promiseWithResolvers<undefined>();
    const onFinished = spyOnMethod(finished, 'resolve');
    const pending = await cancelStreamDuringPull({
      asyncWorkFinished: () => finished.resolve(undefined),
    });
    await setImmediate();
    expect(onFinished.callCount).to.equal(0);
    const item = promiseWithResolvers<string>();
    pending.resolve({ done: false, value: item.promise });
    await setImmediate();
    expect(onFinished.callCount).to.equal(0);
    item.resolve('late');
    await finished.promise;
  });

  it('observes an item yielded after stream cancellation', async () => {
    const pending = await cancelStreamDuringPull();
    const item = Promise.resolve('late');
    const observed = spyOnMethod(item, 'then');
    pending.resolve({ done: false, value: item });
    await resolveOnNextTick();
    expect(observed.callCount).to.equal(1);
  });

  it('aborts a stream item when its own resolver cancels before returning', async () => {
    const controller = new AbortController();
    const initial = promiseWithResolvers<string>();
    const child = { name: () => 'late' };
    const name = spyOnMethod(child, 'name');
    const finished = promiseWithResolvers<undefined>();
    const result = experimentalExecuteIncrementally({
      schema: buildSchema(`
        type Query { items: [Item] blocker: String }
        type Item { child: Child }
        type Child { name: String }
      `),
      document: parse('{ items @stream { child { name } } blocker }'),
      rootValue: {
        items: [
          {
            child() {
              controller.abort();
              return Promise.resolve(child);
            },
          },
        ],
        blocker: initial.promise,
      },
      enableEarlyExecution: true,
      abortSignal: controller.signal,
      hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
    });
    await expectPromise(result).toRejectWith('This operation was aborted');
    initial.resolve('done');
    await finished.promise;
    expect(name.callCount).to.equal(0);
  });

  it('Does not execute early if not specified', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);
    const order: Array<number> = [];
    const result = await complete(document, {
      friendList: () =>
        friends.map((f, i) => ({
          id: async () => {
            const slowness = 3 - i;
            for (let j = 0; j < slowness; j++) {
              // eslint-disable-next-line no-await-in-loop
              await resolveOnNextTick();
            }
            order.push(i);
            return f.id;
          },
        })),
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '1' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '2' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
    expect(order).to.deep.equal([0, 1, 2]);
  });
  it('delivers ready eager items together while a later item is pending', async () => {
    const first = promiseWithResolvers<string>();
    const second = promiseWithResolvers<string>();
    const last = promiseWithResolvers<string>();
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ scalarList @stream }'),
      rootValue: { scalarList: [first.promise, second.promise, last.promise] },
      enableEarlyExecution: true,
    });
    assert('initialResult' in result);
    expectJSON(result.initialResult).toDeepEqual({
      data: { scalarList: [] },
      pending: [{ id: '0', path: ['scalarList'] }],
      hasNext: true,
    });

    const next = result.subsequentResults.next();
    first.resolve('apple');
    second.resolve('banana');
    expectJSON(await next).toDeepEqual({
      value: {
        incremental: [{ items: ['apple', 'banana'], id: '0' }],
        hasNext: true,
      },
      done: false,
    });

    last.resolve('coconut');
    expectJSON(await result.subsequentResults.next()).toDeepEqual({
      value: {
        incremental: [{ items: ['coconut'], id: '0' }],
        completed: [{ id: '0' }],
        hasNext: false,
      },
      done: false,
    });
  });
  it('Executes early if specified', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);
    const order: Array<number> = [];
    const result = await complete(
      document,
      {
        friendList: () =>
          friends.map((f, i) => ({
            id: async () => {
              const slowness = 3 - i;
              for (let j = 0; j < slowness; j++) {
                // eslint-disable-next-line no-await-in-loop
                await resolveOnNextTick();
              }
              order.push(i);
              return f.id;
            },
          })),
      },
      true,
    );
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '1' }, { id: '2' }, { id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
    expect(order).to.deep.equal([2, 1, 0]);
  });
  it('Can stream a field that returns a list with nested promises', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 2) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      friendList: () =>
        friends.map((f) => ({
          name: Promise.resolve(f.name),
          id: Promise.resolve(f.id),
        })),
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [
            {
              name: 'Luke',
              id: '1',
            },
            {
              name: 'Han',
              id: '2',
            },
          ],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [
              {
                name: 'Leia',
                id: '3',
              },
            ],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Handles rejections in a field that returns a list of promises before initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 2) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      friendList: () =>
        friends.map((f, i) => {
          if (i === 1) {
            return Promise.reject(new Error('bad'));
          }
          return Promise.resolve(f);
        }),
    });
    expectJSON(result).toDeepEqual([
      {
        errors: [
          {
            message: 'bad',
            locations: [{ line: 3, column: 9 }],
            path: ['friendList', 1],
          },
        ],
        data: {
          friendList: [{ name: 'Luke', id: '1' }, null],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Leia', id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Handles rejections in a field that returns a list of promises after initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      friendList: () =>
        friends.map((f, i) => {
          if (i === 1) {
            return Promise.reject(new Error('bad'));
          }
          return Promise.resolve(f);
        }),
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [{ name: 'Luke', id: '1' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message: 'bad',
                locations: [{ line: 3, column: 9 }],
                path: ['friendList', 1],
              },
            ],
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Leia', id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can stream a field that returns an async iterable', async () => {
    const document = parse(`
      query {
        friendList @stream {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve(friends[0]);
        yield await Promise.resolve(friends[1]);
        yield await Promise.resolve(friends[2]);
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Luke', id: '1' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [
              { name: 'Han', id: '2' },
              { name: 'Leia', id: '3' },
            ],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can stream multi-dimensional lists from async iterable', async () => {
    async function* innerList(fruit: string) {
      for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        yield await Promise.resolve(fruit);
      }
    }
    const document = parse('{ scalarListList @stream(initialCount: 1) }');
    const result = await complete(document, {
      async *scalarListList() {
        yield await Promise.resolve(innerList('apple'));
        yield await Promise.resolve(innerList('banana'));
        yield await Promise.resolve(innerList('coconut'));
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarListList: [['apple', 'apple', 'apple']],
        },
        pending: [{ id: '0', path: ['scalarListList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [['banana', 'banana', 'banana']],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [['coconut', 'coconut', 'coconut']],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Can stream a field that returns an async iterable, using a non-zero initialCount', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 2) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve(friends[0]);
        yield await Promise.resolve(friends[1]);
        yield await Promise.resolve(friends[2]);
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [
            { name: 'Luke', id: '1' },
            { name: 'Han', id: '2' },
          ],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ name: 'Leia', id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Negative values of initialCount throw field errors on a field that returns an async iterable', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: -2) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        // no-op, not called
      },
    });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'initialCount must be a positive integer',
          locations: [{ line: 3, column: 9 }],
          path: ['friendList'],
        },
      ],
      data: {
        friendList: null,
      },
    });
  });

  it('closes an unused async source when stream setup fails', async () => {
    const source = values();
    const next = spyOnMethod(source, 'next');
    const returned = spyOnMethod(source, 'return');
    await complete(parse('{ friendList @stream(initialCount: -1) { name } }'), {
      friendList: source,
    });
    expect(next.callCount).to.equal(0);
    expect(returned.callCount).to.equal(1);

    async function* values() {
      yield await Promise.resolve(friends[0]);
    }
  });
  it('Does not execute early if not specified, when streaming from an async iterable', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);
    const order: Array<number> = [];
    // eslint-disable-next-line @typescript-eslint/require-await
    const slowFriend = async (n: number) => ({
      id: async () => {
        const slowness = (3 - n) * 10;
        for (let j = 0; j < slowness; j++) {
          // eslint-disable-next-line no-await-in-loop
          await resolveOnNextTick();
        }
        order.push(n);
        return friends[n].id;
      },
    });
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve(slowFriend(0));
        yield await Promise.resolve(slowFriend(1));
        yield await Promise.resolve(slowFriend(2));
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '1' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '2' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
    expect(order).to.deep.equal([0, 1, 2]);
  });
  it('Executes early if specified when streaming from an async iterable', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);
    const order: Array<number> = [];
    const slowFriend = (n: number) => ({
      id: async () => {
        const slowness = (3 - n) * 10;
        for (let j = 0; j < slowness; j++) {
          // eslint-disable-next-line no-await-in-loop
          await resolveOnNextTick();
        }
        order.push(n);
        return friends[n].id;
      },
    });
    const result = await complete(
      document,
      {
        async *friendList() {
          yield await Promise.resolve(slowFriend(0));
          yield await Promise.resolve(slowFriend(1));
          yield await Promise.resolve(slowFriend(2));
        },
      },
      true,
    );
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '1' }, { id: '2' }, { id: '3' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
    expect(order).to.deep.equal([2, 1, 0]);
  });
  it('Can handle concurrent calls to .next() without waiting', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 2) {
          name
          id
        }
      }
    `);
    const result = await completeAsync(document, 2, {
      async *friendList() {
        yield await Promise.resolve(friends[0]);
        yield await Promise.resolve(friends[1]);
        yield await Promise.resolve(friends[2]);
      },
    });
    expectJSON(result).toDeepEqual([
      {
        done: false,
        value: {
          data: {
            friendList: [
              { name: 'Luke', id: '1' },
              { name: 'Han', id: '2' },
            ],
          },
          pending: [{ id: '0', path: ['friendList'] }],
          hasNext: true,
        },
      },
      {
        done: false,
        value: {
          incremental: [
            {
              items: [{ name: 'Leia', id: '3' }],
              id: '0',
            },
          ],
          completed: [{ id: '0' }],
          hasNext: false,
        },
      },
      { done: true, value: undefined },
    ]);
  });
  it('Handles error thrown in async iterable before initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 2) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve(friends[0]);
        throw new Error('bad');
      },
    });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'bad',
          locations: [{ line: 3, column: 9 }],
          path: ['friendList'],
        },
      ],
      data: {
        friendList: null,
      },
    });
  });
  describe('list iteration errors', () => {
    const errors = [
      {
        message: 'iteration failed',
        locations: [{ line: 1, column: 3 }],
        path: ['scalarList'],
      },
    ];

    it('reports an error reached in the initial payload', async () => {
      expectJSON(await completeStreamWithIterationError(2)).toDeepEqual({
        data: { scalarList: null },
        errors,
      });
    });

    it('reports an error reached in a subsequent payload', async () => {
      expectJSON(await completeStreamWithIterationError(1)).toDeepEqual([
        {
          data: { scalarList: ['first'] },
          pending: [{ id: '0', path: ['scalarList'] }],
          hasNext: true,
        },
        { completed: [{ id: '0', errors }], hasNext: false },
      ]);
    });
  });

  it('Handles error thrown in async iterable after initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          name
          id
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve(friends[0]);
        throw new Error('bad');
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [{ name: 'Luke', id: '1' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'bad',
                locations: [{ line: 3, column: 9 }],
                path: ['friendList'],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Handles null returned in non-null list items after initialCount is reached', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          name
        }
      }
    `);
    const result = await complete(document, {
      nonNullFriendList: () => [friends[0], null, friends[1]],
    });

    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ name: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field Query.nonNullFriendList.',
                locations: [{ line: 3, column: 9 }],
                path: ['nonNullFriendList', 1],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Handles null returned in non-null async iterable list items after initialCount is reached', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          name
        }
      }
    `);
    const result = await complete(document, {
      async *nonNullFriendList() {
        try {
          yield await Promise.resolve(friends[0]);
          yield await Promise.resolve(null); /* node:coverage disable */
          // Not reachable, early return
        } finally {
          /* node:coverage enable */
          // eslint-disable-next-line no-unsafe-finally
          throw new Error('Oops');
        }
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ name: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field Query.nonNullFriendList.',
                locations: [{ line: 3, column: 9 }],
                path: ['nonNullFriendList', 1],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Drains sync iterators with later promises when null bubbles past the stream', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          name
        }
      }
    `);
    let unhandledRejection: unknown = null;
    const unhandledRejectionListener = (reason: unknown) => {
      unhandledRejection = reason;
    };
    // eslint-disable-next-line no-undef
    process.on('unhandledRejection', unhandledRejectionListener);
    let index = 0;
    const values = [friends[0], null, delayedReject('third bad')];

    const nonNullFriendList = {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        const value = values[index++];
        if (value === undefined) {
          return { done: true, value: undefined };
        }
        return { done: false, value };
      },
      return() {
        throw new Error('ignored return error');
      },
    };
    const returnSpy = spyOnMethod(nonNullFriendList, 'return');
    const result = await complete(document, { nonNullFriendList });

    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    // eslint-disable-next-line no-undef
    process.removeListener('unhandledRejection', unhandledRejectionListener);

    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ name: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field Query.nonNullFriendList.',
                locations: [{ line: 3, column: 9 }],
                path: ['nonNullFriendList', 1],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
    expect(returnSpy.callCount).to.equal(0);
    expect(index).to.equal(4);
    expect(unhandledRejection).to.equal(null);
  });
  it('Handles errors thrown by completeValue after initialCount is reached', async () => {
    const document = parse(`
      query {
        scalarList @stream(initialCount: 1)
      }
    `);
    const result = await complete(document, {
      scalarList: () => [friends[0].name, {}],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          scalarList: ['Luke'],
        },
        pending: [{ id: '0', path: ['scalarList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message: 'String cannot represent value: {}',
                locations: [{ line: 3, column: 9 }],
                path: ['scalarList', 1],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Handles async errors thrown by completeValue after initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    const result = await complete(document, {
      friendList: () => [
        Promise.resolve({ nonNullName: friends[0].name }),
        Promise.resolve({
          nonNullName: () => Promise.reject(new Error('Oops')),
        }),
        Promise.resolve({ nonNullName: friends[1].name }),
      ],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['friendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ nonNullName: 'Han' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Handles nested async errors thrown by completeValue after initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    const result = await complete(document, {
      friendList: () => [
        { nonNullName: Promise.resolve(friends[0].name) },
        { nonNullName: Promise.reject(new Error('Oops')) },
        { nonNullName: Promise.resolve(friends[1].name) },
      ],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['friendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ nonNullName: 'Han' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });

  it('Stops late stream item completion after item null bubbling', async () => {
    const lateMetadataType = new GraphQLObjectType({
      name: 'LateStreamMetadata',
      fields: {
        value: { type: GraphQLString },
      },
    });
    const lateFriendType = new GraphQLObjectType({
      name: 'LateStreamFriend',
      fields: {
        metadata: { type: lateMetadataType },
        nonNullName: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    const lateSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'LateStreamQuery',
        fields: {
          friendList: {
            type: new GraphQLList(lateFriendType),
          },
        },
      }),
    });
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          metadata {
            value
          }
          nonNullName
        }
      }
    `);
    const { promise: metadataPromise, resolve: resolveMetadata } =
      promiseWithResolvers<{ value: () => string }>();
    const execution = await experimentalExecuteIncrementally({
      schema: lateSchema,
      document,
      rootValue: {
        friendList: () => [
          Promise.resolve({
            metadata: { value: 'ready' },
            nonNullName: friends[0].name,
          }),
          Promise.resolve({
            metadata: () => metadataPromise,
            nonNullName: () => Promise.reject(new Error('Oops')),
          }),
          Promise.resolve({
            metadata: { value: 'later' },
            nonNullName: friends[1].name,
          }),
        ],
      },
    });
    assert('initialResult' in execution);
    const results: Array<
      InitialIncrementalExecutionResult | SubsequentIncrementalExecutionResult
    > = [execution.initialResult];
    for await (const patch of execution.subsequentResults) {
      results.push(patch);
    }

    expectJSON(results).toDeepEqual([
      {
        data: {
          friendList: [{ metadata: { value: 'ready' }, nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 7, column: 11 }],
                path: ['friendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ metadata: { value: 'later' }, nonNullName: 'Han' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);

    const lateMetadata = {
      value: () => 'late value',
    };
    const lateMetadataValueSpy = spyOnMethod(lateMetadata, 'value');
    resolveMetadata(lateMetadata);
    await resolveOnNextTick();
    await resolveOnNextTick();
    expect(lateMetadataValueSpy.callCount).to.equal(0);
  });

  it('Handles async errors thrown by completeValue after initialCount is reached for a non-nullable list', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    const result = await complete(document, {
      nonNullFriendList: () => [
        Promise.resolve({ nonNullName: friends[0].name }),
        Promise.resolve({
          nonNullName: () => Promise.reject(new Error('Oops')),
        }),
        Promise.resolve({ nonNullName: friends[1].name }),
      ],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['nonNullFriendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Handles nested async errors thrown by completeValue after initialCount is reached for a non-nullable list', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    const result = await complete(document, {
      nonNullFriendList: () => [
        { nonNullName: Promise.resolve(friends[0].name) },
        { nonNullName: Promise.reject(new Error('Oops')) },
        { nonNullName: Promise.resolve(friends[1].name) },
      ],
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['nonNullFriendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Handles async errors thrown by completeValue after initialCount is reached from async iterable', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve({ nonNullName: friends[0].name });
        yield await Promise.resolve({
          nonNullName: () => Promise.reject(new Error('Oops')),
        });
        yield await Promise.resolve({ nonNullName: friends[1].name });
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['friendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ nonNullName: 'Han' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Handles async errors thrown by completeValue after initialCount is reached from async generator for a non-nullable list', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    const result = await complete(document, {
      async *nonNullFriendList() {
        yield await Promise.resolve({ nonNullName: friends[0].name });
        yield await Promise.resolve({
          nonNullName: () => Promise.reject(new Error('Oops')),
        }); /* node:coverage disable */
      } /* node:coverage enable */,
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['nonNullFriendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Handles async errors thrown by completeValue after initialCount is reached from async iterable for a non-nullable list when the async iterable does not provide a return method) ', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    let count = 0;
    const result = await complete(document, {
      nonNullFriendList: {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            switch (count++) {
              case 0:
                return Promise.resolve({
                  done: false,
                  value: { nonNullName: friends[0].name },
                });
              case 1:
                return Promise.resolve({
                  done: false,
                  value: {
                    nonNullName: () => Promise.reject(new Error('Oops')),
                  },
                });
              // Not reached
              /* node:coverage ignore next 5 */
              case 2:
                return Promise.resolve({
                  done: false,
                  value: { nonNullName: friends[1].name },
                });
            }
          },
        }),
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['nonNullFriendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
  });
  it('Handles async errors thrown by completeValue after initialCount is reached from async iterable for a non-nullable list when the async iterable provides concurrent next/return methods and has a slow return ', async () => {
    const document = parse(`
      query {
        nonNullFriendList @stream(initialCount: 1) {
          nonNullName
        }
      }
    `);
    let count = 0;
    let returned = false;
    const result = await complete(document, {
      nonNullFriendList: {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            /* node:coverage ignore next 3 */
            if (returned) {
              return Promise.resolve({ done: true });
            }
            switch (count++) {
              case 0:
                return Promise.resolve({
                  done: false,
                  value: { nonNullName: friends[0].name },
                });
              case 1:
                return Promise.resolve({
                  done: false,
                  value: {
                    nonNullName: () => Promise.reject(new Error('Oops')),
                  },
                });
              // Not reached
              /* node:coverage ignore next 5 */
              case 2:
                return Promise.resolve({
                  done: false,
                  value: { nonNullName: friends[1].name },
                });
            }
          },
          return: async () => {
            await resolveOnNextTick();
            returned = true;
            return { done: true };
          },
        }),
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nonNullFriendList: [{ nonNullName: 'Luke' }],
        },
        pending: [{ id: '0', path: ['nonNullFriendList'] }],
        hasNext: true,
      },
      {
        completed: [
          {
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 4, column: 11 }],
                path: ['nonNullFriendList', 1, 'nonNullName'],
              },
            ],
          },
        ],
        hasNext: false,
      },
    ]);
    expect(returned).to.equal(true);
  });
  it('Filters payloads that are nulled', async () => {
    const document = parse(`
      query {
        nestedObject {
          nonNullScalarField
          nestedFriendList @stream(initialCount: 0) {
            name
          }
        }
      }
    `);
    const result = await complete(document, {
      nestedObject: {
        nonNullScalarField: () => Promise.resolve(null),
        async *nestedFriendList() {
          yield await Promise.resolve(friends[0]); /* node:coverage disable */
        } /* node:coverage enable */,
      },
    });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Cannot return null for non-nullable field NestedObject.nonNullScalarField.',
          locations: [{ line: 4, column: 11 }],
          path: ['nestedObject', 'nonNullScalarField'],
        },
      ],
      data: {
        nestedObject: null,
      },
    });
  });
  it('Filters payloads that are nulled by a later synchronous error', async () => {
    const document = parse(`
      query {
        nestedObject {
          nestedFriendList @stream(initialCount: 0) {
            name
          }
          nonNullScalarField
        }
      }
    `);
    const result = await complete(document, {
      nestedObject: {
        async *nestedFriendList() {
          yield await Promise.resolve(friends[0]); /* node:coverage disable */
        } /* node:coverage enable */,
        nonNullScalarField: () => null,
      },
    });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Cannot return null for non-nullable field NestedObject.nonNullScalarField.',
          locations: [{ line: 7, column: 11 }],
          path: ['nestedObject', 'nonNullScalarField'],
        },
      ],
      data: {
        nestedObject: null,
      },
    });
  });
  it('Does not filter payloads when null error is in a different path', async () => {
    const document = parse(`
      query {
        otherNestedObject: nestedObject {
          ... @defer {
            scalarField
          }
        }
        nestedObject {
          nestedFriendList @stream(initialCount: 0) {
            name
          }
        }
      }
    `);
    const result = await complete(document, {
      nestedObject: {
        scalarField: () => Promise.reject(new Error('Oops')),
        async *nestedFriendList() {
          yield await Promise.resolve(friends[0]);
        },
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          otherNestedObject: {},
          nestedObject: { nestedFriendList: [] },
        },
        pending: [
          { id: '0', path: ['otherNestedObject'] },
          { id: '1', path: ['nestedObject', 'nestedFriendList'] },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            data: { scalarField: null },
            id: '0',
            errors: [
              {
                message: 'Oops',
                locations: [{ line: 5, column: 13 }],
                path: ['otherNestedObject', 'scalarField'],
              },
            ],
          },
          {
            items: [{ name: 'Luke' }],
            id: '1',
          },
        ],
        completed: [{ id: '0' }, { id: '1' }],
        hasNext: false,
      },
    ]);
  });
  it('Cancels async stream items when null bubbles past the stream', async () => {
    const document = parse(`
      query {
        nestedObject {
          nestedFriendList @stream(initialCount: 0) {
            name
          }
          nonNullScalarField
        }
      }
    `);
    const { promise: friendsStarted, resolve: resolveFriendsStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: nonNullPromise, resolve: resolveNonNull } =
      promiseWithResolvers<string | null>();
    const { promise: namePromise, resolve: resolveName } =
      promiseWithResolvers<string>();

    const resultPromise = experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          nestedFriendList() {
            resolveFriendsStarted();
            return [{ name: namePromise }];
          },
          nonNullScalarField() {
            return nonNullPromise;
          },
        },
      },
      enableEarlyExecution: true,
    });

    await friendsStarted;
    await resolveOnNextTick();
    resolveNonNull(null);

    const result = await resultPromise;
    assert(!('initialResult' in result));
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message:
            'Cannot return null for non-nullable field NestedObject.nonNullScalarField.',
          locations: [{ line: 7, column: 11 }],
          path: ['nestedObject', 'nonNullScalarField'],
        },
      ],
      data: {
        nestedObject: null,
      },
    });

    resolveName('Luke');
  });
  it('Releases a buffered shared stream after its other fragment fails', async () => {
    const document = parse(`
      {
        nestedObject {
          ... @defer(label: "R") {
            nonNullScalarField
            ...Friends
          }
          ... @defer(label: "P") {
            scalarField
            ... @defer(label: "C") {
              ...Friends
            }
          }
        }
      }
      fragment Friends on NestedObject {
        nestedFriendList @stream(initialCount: 0) {
          name
        }
      }
    `);
    const { promise: scalarPromise, resolve: resolveScalar } =
      promiseWithResolvers<string>();

    const result = experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          nonNullScalarField: null,
          scalarField: scalarPromise,
          nestedFriendList: friends,
        },
      },
    });

    assert('initialResult' in result);

    expectJSON(result.initialResult).toDeepEqual({
      data: {
        nestedObject: {},
      },
      pending: [
        { id: '0', path: ['nestedObject'], label: 'R' },
        { id: '1', path: ['nestedObject'], label: 'P' },
      ],
      hasNext: true,
    });

    const iterator = result.subsequentResults[Symbol.asyncIterator]();

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        completed: [
          {
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field NestedObject.nonNullScalarField.',
                locations: [{ line: 5, column: 13 }],
                path: ['nestedObject', 'nonNullScalarField'],
              },
            ],
          },
        ],
        hasNext: true,
      },
      done: false,
    });

    resolveScalar('parent');

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        pending: [
          { id: '2', path: ['nestedObject'], label: 'C' },
          { id: '3', path: ['nestedObject', 'nestedFriendList'] },
        ],
        incremental: [
          {
            id: '1',
            data: { scalarField: 'parent' },
          },
          {
            id: '2',
            data: { nestedFriendList: [] },
          },
        ],
        completed: [{ id: '1' }, { id: '2' }],
        hasNext: true,
      },
      done: false,
    });

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        incremental: [
          {
            id: '3',
            items: [{ name: 'Luke' }, { name: 'Han' }, { name: 'Leia' }],
          },
        ],
        completed: [{ id: '3' }],
        hasNext: false,
      },
      done: false,
    });

    expectJSON(await iterator.next()).toDeepEqual({
      value: undefined,
      done: true,
    });
  });

  it('Starts a shared stream before another fragment finishes its separate field', async () => {
    const document = parse(`
      {
        nestedObject {
          ... @defer(label: "R") {
            nonNullScalarField
            ...Friends
          }
          ... @defer(label: "P") {
            scalarField
            ... @defer(label: "C") {
              ...Friends
            }
          }
        }
      }
      fragment Friends on NestedObject {
        nestedFriendList @stream(initialCount: 0) {
          name
        }
      }
    `);
    const { promise: scalarPromise, resolve: resolveScalar } =
      promiseWithResolvers<string>();
    const { promise: nonNullScalarPromise, resolve: resolveNonNullScalar } =
      promiseWithResolvers<string>();
    const result = experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          nonNullScalarField: nonNullScalarPromise,
          scalarField: scalarPromise,
          nestedFriendList: friends,
        },
      },
    });

    assert('initialResult' in result);

    expectJSON(result.initialResult).toDeepEqual({
      data: { nestedObject: {} },
      pending: [
        { id: '0', path: ['nestedObject'], label: 'R' },
        { id: '1', path: ['nestedObject'], label: 'P' },
      ],
      hasNext: true,
    });

    const iterator = result.subsequentResults[Symbol.asyncIterator]();

    resolveScalar('parent');

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        pending: [
          { id: '2', path: ['nestedObject'], label: 'C' },
          { id: '3', path: ['nestedObject', 'nestedFriendList'] },
        ],
        incremental: [
          { id: '1', data: { scalarField: 'parent' } },
          { id: '2', data: { nestedFriendList: [] } },
        ],
        completed: [{ id: '1' }, { id: '2' }],
        hasNext: true,
      },
      done: false,
    });
    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        incremental: [
          {
            id: '3',
            items: [{ name: 'Luke' }, { name: 'Han' }, { name: 'Leia' }],
          },
        ],
        completed: [{ id: '3' }],
        hasNext: true,
      },
      done: false,
    });

    resolveNonNullScalar('root');

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        incremental: [{ id: '0', data: { nonNullScalarField: 'root' } }],
        completed: [{ id: '0' }],
        hasNext: false,
      },
      done: false,
    });
    expectJSON(await iterator.next()).toDeepEqual({
      value: undefined,
      done: true,
    });
  });

  it('Does not publish a shared stream when its remaining fragment replays a failure', async () => {
    const document = parse(`
      {
        nestedObject {
          ... @defer(label: "R") {
            nonNullScalarField
            ...Friends
          }
          ... @defer(label: "P") {
            scalarField
            ... @defer(label: "C") {
              nonNullScalarField
              ...Friends
            }
          }
        }
      }
      fragment Friends on NestedObject {
        nestedFriendList @stream(initialCount: 0) {
          name
        }
      }
    `);
    const { promise: scalarPromise, resolve: resolveScalar } =
      promiseWithResolvers<string>();
    const { promise: friendsPromise, resolve: resolveFriends } =
      promiseWithResolvers<typeof friends>();
    const result = experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          nonNullScalarField: null,
          scalarField: scalarPromise,
          nestedFriendList: friendsPromise,
        },
      },
    });

    assert('initialResult' in result);

    expectJSON(result.initialResult).toDeepEqual({
      data: { nestedObject: {} },
      pending: [
        { id: '0', path: ['nestedObject'], label: 'R' },
        { id: '1', path: ['nestedObject'], label: 'P' },
      ],
      hasNext: true,
    });

    const iterator = result.subsequentResults[Symbol.asyncIterator]();

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        completed: [
          {
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field NestedObject.nonNullScalarField.',
                locations: [
                  { line: 5, column: 13 },
                  { line: 11, column: 15 },
                ],
                path: ['nestedObject', 'nonNullScalarField'],
              },
            ],
          },
        ],
        hasNext: true,
      },
      done: false,
    });

    resolveFriends(friends);
    await resolveOnNextTick();
    resolveScalar('parent');

    expectJSON(await iterator.next()).toDeepEqual({
      value: {
        pending: [{ id: '2', path: ['nestedObject'], label: 'C' }],
        incremental: [{ id: '1', data: { scalarField: 'parent' } }],
        completed: [
          { id: '1' },
          {
            id: '2',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field NestedObject.nonNullScalarField.',
                locations: [
                  { line: 5, column: 13 },
                  { line: 11, column: 15 },
                ],
                path: ['nestedObject', 'nonNullScalarField'],
              },
            ],
          },
        ],
        hasNext: false,
      },
      done: false,
    });
    expectJSON(await iterator.next()).toDeepEqual({
      value: undefined,
      done: true,
    });
  });

  it('Filters stream payloads that are nulled in a deferred payload', async () => {
    const document = parse(`
      query {
        nestedObject {
          ... @defer {
            deeperNestedObject {
              nonNullScalarField
              deeperNestedFriendList @stream(initialCount: 0) {
                name
              }
            }
          }
        }
      }
    `);
    const result = await complete(document, {
      nestedObject: {
        deeperNestedObject: {
          nonNullScalarField: () => Promise.resolve(null),
          async *deeperNestedFriendList() {
            yield await Promise.resolve(friends[0]); /* node:coverage disable */
          } /* node:coverage enable */,
        },
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nestedObject: {},
        },
        pending: [{ id: '0', path: ['nestedObject'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            data: {
              deeperNestedObject: null,
            },
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field DeeperNestedObject.nonNullScalarField.',
                locations: [{ line: 6, column: 15 }],
                path: [
                  'nestedObject',
                  'deeperNestedObject',
                  'nonNullScalarField',
                ],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Filters defer payloads that are nulled in a stream response', async () => {
    const document = parse(`
    query {
      friendList @stream(initialCount: 0) {
        nonNullName
        ... @defer {
          name
        }
      }
    }
  `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve({
          name: friends[0].name,
          nonNullName: () => Promise.resolve(null),
        });
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [null],
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field Friend.nonNullName.',
                locations: [{ line: 4, column: 9 }],
                path: ['friendList', 0, 'nonNullName'],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });

  it('Returns iterator and ignores errors when stream payloads are filtered', async () => {
    let requested = false;
    const iterable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        /* node:coverage disable */
        if (requested) {
          // stream is filtered, next is not called, and so this is not reached.
          return Promise.reject(new Error('Oops'));
        } /* node:coverage enable */
        requested = true;
        const friend = friends[0];
        return Promise.resolve({
          done: false,
          value: {
            name: friend.name,
            nonNullName: null,
          },
        });
      },
      return() {
        // Ignores errors from return.
        return Promise.reject(new Error('Oops'));
      },
    };
    const returnSpy = spyOnMethod(iterable, 'return');

    const document = parse(`
      query {
        nestedObject {
          ... @defer {
            deeperNestedObject {
              nonNullScalarField
              deeperNestedFriendList @stream(initialCount: 0) {
                name
              }
            }
          }
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          deeperNestedObject: {
            nonNullScalarField: () => Promise.resolve(null),
            deeperNestedFriendList: iterable,
          },
        },
      },
      enableEarlyExecution: true,
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        nestedObject: {},
      },
      pending: [{ id: '0', path: ['nestedObject'] }],
      hasNext: true,
    });

    const result2 = await iterator.next();
    expectJSON(result2).toDeepEqual({
      done: false,
      value: {
        incremental: [
          {
            data: {
              deeperNestedObject: null,
            },
            id: '0',
            errors: [
              {
                message:
                  'Cannot return null for non-nullable field DeeperNestedObject.nonNullScalarField.',
                locations: [{ line: 6, column: 15 }],
                path: [
                  'nestedObject',
                  'deeperNestedObject',
                  'nonNullScalarField',
                ],
              },
            ],
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    });

    const result3 = await iterator.next();
    expectJSON(result3).toDeepEqual({ done: true, value: undefined });

    assert(returnSpy.callCount === 1);
  });
  it('Handles promises returned by completeValue after initialCount is reached', async () => {
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          id
          name
        }
      }
    `);
    const result = await complete(document, {
      async *friendList() {
        yield await Promise.resolve(friends[0]);
        yield await Promise.resolve(friends[1]);
        yield await Promise.resolve({
          id: friends[2].id,
          name: () => Promise.resolve(friends[2].name),
        });
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          friendList: [{ id: '1', name: 'Luke' }],
        },
        pending: [{ id: '0', path: ['friendList'] }],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '2', name: 'Han' }],
            id: '0',
          },
        ],
        hasNext: true,
      },
      {
        incremental: [
          {
            items: [{ id: '3', name: 'Leia' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    ]);
  });
  it('Handles overlapping deferred and non-deferred streams', async () => {
    // NOTE: This is an *invalid* query, but it should be an *executable* query.
    // Validation rejects the overlapping @stream selections. See
    // https://github.com/graphql/defer-stream-wg/discussions/100.
    //
    // The query selects the same stream field twice. The non-deferred selection
    // asks for `id`. The deferred stream selection asks for `id`, `name`, and
    // an inner deferred `innerName`.
    //
    // Stream item completion later sees one merged stream. Without rewriting
    // the stream field details to clear inherited defer usage, `name` would be
    // treated as still belonging to the outer @defer instead of to the stream
    // item. The bad stream payload would be `items: [{ id: '1' }]` and then
    // `items: [{ id: '2' }]`; the `name` fields would be dropped even though
    // the `innerName` payloads would still be emitted.
    //
    // `getStreamUsage` avoids that by rewriting the stream field details to
    // clear inherited defer usage before those details are reused to complete
    // stream items.
    //
    // The inner @defer is included only because it forces stream item
    // completion through execution planning. Without it, a fast path executes
    // all collected fields directly and this bug would not be exposed.
    const document = parse(`
      query {
        nestedObject {
          nestedFriendList @stream(initialCount: 0) {
            id
          }
        }
        nestedObject {
          ... @defer {
            nestedFriendList @stream(initialCount: 0) {
              id
              name
              ... @defer {
                innerName: name
              }
            }
          }
        }
      }
    `);
    const result = await complete(document, {
      nestedObject: {
        async *nestedFriendList() {
          yield await Promise.resolve(friends[0]);
          yield await Promise.resolve(friends[1]);
        },
      },
    });
    expectJSON(result).toDeepEqual([
      {
        data: {
          nestedObject: {
            nestedFriendList: [],
          },
        },
        pending: [{ id: '0', path: ['nestedObject', 'nestedFriendList'] }],
        hasNext: true,
      },
      {
        pending: [{ id: '1', path: ['nestedObject', 'nestedFriendList', 0] }],
        incremental: [
          {
            items: [{ id: '1', name: 'Luke' }],
            id: '0',
          },
          {
            data: { innerName: 'Luke' },
            id: '1',
          },
        ],
        completed: [{ id: '1' }],
        hasNext: true,
      },
      {
        pending: [{ id: '2', path: ['nestedObject', 'nestedFriendList', 1] }],
        incremental: [
          {
            items: [{ id: '2', name: 'Han' }],
            id: '0',
          },
          {
            data: { innerName: 'Han' },
            id: '2',
          },
        ],
        completed: [{ id: '0' }, { id: '2' }],
        hasNext: false,
      },
    ]);
  });
  it('Re-promotes a completed stream when a slower sibling defer resolves later', async () => {
    const { promise: slowFieldPromise, resolve: resolveSlowField } =
      promiseWithResolvers<string>();
    // NOTE: This is an *invalid* query, but it should be an *executable* query.
    // Validation rejects the overlapping @stream selections. See
    // https://github.com/graphql/defer-stream-wg/discussions/100.
    const document = parse(`
      query {
        nestedObject {
          ... @defer {
            nestedFriendList @stream { name }
          }
          ... @defer {
            scalarField
            nestedFriendList @stream { name }
          }
        }
      }
    `);
    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          nestedFriendList: () => friends,
          scalarField: slowFieldPromise,
        },
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        nestedObject: {},
      },
      pending: [
        { id: '0', path: ['nestedObject'] },
        { id: '1', path: ['nestedObject'] },
      ],
      hasNext: true,
    });

    const result2 = await iterator.next();
    expectJSON(result2).toDeepEqual({
      value: {
        pending: [{ id: '2', path: ['nestedObject', 'nestedFriendList'] }],
        incremental: [
          {
            data: {
              nestedFriendList: [],
            },
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: true,
      },
      done: false,
    });

    resolveSlowField('slow');

    const result3 = await iterator.next();
    expectJSON(result3).toDeepEqual({
      value: {
        incremental: [
          {
            items: [{ name: 'Luke' }, { name: 'Han' }, { name: 'Leia' }],
            id: '2',
          },
        ],
        completed: [{ id: '2' }],
        hasNext: true,
      },
      done: false,
    });

    const result4 = await iterator.next();
    expectJSON(result4).toDeepEqual({
      value: {
        incremental: [
          {
            data: {
              scalarField: 'slow',
            },
            id: '1',
          },
        ],
        completed: [{ id: '1' }],
        hasNext: false,
      },
      done: false,
    });

    const result5 = await iterator.next();
    expectJSON(result5).toDeepEqual({
      done: true,
      value: undefined,
    });
  });
  it('Returns payloads in correct order when parent deferred fragment resolves slower than stream', async () => {
    const { promise: slowFieldPromise, resolve: resolveSlowField } =
      promiseWithResolvers();
    const document = parse(`
      query {
        nestedObject {
          ... DeferFragment @defer
        }
      }
      fragment DeferFragment on NestedObject {
        scalarField
        nestedFriendList @stream(initialCount: 0) {
          name
        }
      }
    `);
    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        nestedObject: {
          scalarField: () => slowFieldPromise,
          async *nestedFriendList() {
            yield await Promise.resolve(friends[0]);
            yield await Promise.resolve(friends[1]);
          },
        },
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        nestedObject: {},
      },
      pending: [{ id: '0', path: ['nestedObject'] }],
      hasNext: true,
    });

    const result2Promise = iterator.next();
    resolveSlowField('slow');
    const result2 = await result2Promise;
    expectJSON(result2).toDeepEqual({
      value: {
        pending: [{ id: '1', path: ['nestedObject', 'nestedFriendList'] }],
        incremental: [
          {
            data: { scalarField: 'slow', nestedFriendList: [] },
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: true,
      },
      done: false,
    });

    const result3 = await iterator.next();
    expectJSON(result3).toDeepEqual({
      value: {
        incremental: [
          {
            items: [{ name: 'Luke' }],
            id: '1',
          },
        ],
        hasNext: true,
      },
      done: false,
    });

    const result4 = await iterator.next();
    expectJSON(result4).toDeepEqual({
      value: {
        incremental: [
          {
            items: [{ name: 'Han' }],
            id: '1',
          },
        ],
        completed: [{ id: '1' }],
        hasNext: false,
      },
      done: false,
    });

    const result5 = await iterator.next();
    expectJSON(result5).toDeepEqual({
      value: undefined,
      done: true,
    });
  });
  it('Can @defer fields that are resolved after async iterable is complete', async () => {
    const { promise: slowFieldPromise, resolve: resolveSlowField } =
      promiseWithResolvers();
    const {
      promise: iterableCompletionPromise,
      resolve: resolveIterableCompletion,
    } = promiseWithResolvers();

    const document = parse(`
    query {
      friendList @stream(label:"stream-label") {
        ...NameFragment @defer(label: "DeferName")
        id
      }
    }
    fragment NameFragment on Friend {
      name
    }
  `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        async *friendList() {
          yield await Promise.resolve(friends[0]);
          yield await Promise.resolve({
            id: friends[1].id,
            name: () => slowFieldPromise,
          });
          await iterableCompletionPromise;
        },
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [],
      },
      pending: [{ id: '0', path: ['friendList'], label: 'stream-label' }],
      hasNext: true,
    });

    const result2Promise = iterator.next();
    resolveIterableCompletion(null);
    const result2 = await result2Promise;
    expectJSON(result2).toDeepEqual({
      value: {
        pending: [{ id: '1', path: ['friendList', 0], label: 'DeferName' }],
        incremental: [
          {
            items: [{ id: '1' }],
            id: '0',
          },
          {
            data: { name: 'Luke' },
            id: '1',
          },
        ],
        completed: [{ id: '1' }],
        hasNext: true,
      },
      done: false,
    });

    const result3Promise = iterator.next();
    resolveSlowField('Han');
    const result3 = await result3Promise;
    expectJSON(result3).toDeepEqual({
      value: {
        pending: [{ id: '2', path: ['friendList', 1], label: 'DeferName' }],
        incremental: [
          {
            items: [{ id: '2' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: true,
      },
      done: false,
    });
    const result4 = await iterator.next();
    expectJSON(result4).toDeepEqual({
      value: {
        incremental: [
          {
            data: { name: 'Han' },
            id: '2',
          },
        ],
        completed: [{ id: '2' }],
        hasNext: false,
      },
      done: false,
    });
    const result5 = await iterator.next();
    expectJSON(result5).toDeepEqual({
      value: undefined,
      done: true,
    });
  });
  it('Can @defer fields that are resolved before async iterable is complete', async () => {
    const { promise: slowFieldPromise, resolve: resolveSlowField } =
      promiseWithResolvers();
    const {
      promise: iterableCompletionPromise,
      resolve: resolveIterableCompletion,
    } = promiseWithResolvers();

    const document = parse(`
    query {
      friendList @stream(initialCount: 1, label:"stream-label") {
        ...NameFragment @defer(label: "DeferName")
        id
      }
    }
    fragment NameFragment on Friend {
      name
    }
  `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        async *friendList() {
          yield await Promise.resolve(friends[0]);
          yield await Promise.resolve({
            id: friends[1].id,
            name: () => slowFieldPromise,
          });
          await iterableCompletionPromise;
        },
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [{ id: '1' }],
      },
      pending: [
        { id: '0', path: ['friendList', 0], label: 'DeferName' },
        { id: '1', path: ['friendList'], label: 'stream-label' },
      ],
      hasNext: true,
    });

    const result2Promise = iterator.next();
    resolveSlowField('Han');
    const result2 = await result2Promise;
    expectJSON(result2).toDeepEqual({
      value: {
        incremental: [
          {
            data: { name: 'Luke' },
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: true,
      },
      done: false,
    });

    const result3 = await iterator.next();
    expectJSON(result3).toDeepEqual({
      value: {
        pending: [{ id: '2', path: ['friendList', 1], label: 'DeferName' }],
        incremental: [
          {
            items: [{ id: '2' }],
            id: '1',
          },
        ],
        hasNext: true,
      },
      done: false,
    });

    const result4 = await iterator.next();
    expectJSON(result4).toDeepEqual({
      value: {
        incremental: [
          {
            data: { name: 'Han' },
            id: '2',
          },
        ],
        completed: [{ id: '2' }],
        hasNext: true,
      },
      done: false,
    });

    const result5Promise = iterator.next();
    resolveIterableCompletion(null);
    const result5 = await result5Promise;
    expectJSON(result5).toDeepEqual({
      value: {
        completed: [{ id: '1' }],
        hasNext: false,
      },
      done: false,
    });

    const result6 = await iterator.next();
    expectJSON(result6).toDeepEqual({
      value: undefined,
      done: true,
    });
  });
  it('Returns underlying async iterables when returned generator is returned', async () => {
    const iterable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        return new Promise(() => {
          /* never resolves */
        });
      },
      return() {
        /* noop */
      },
    };
    const returnSpy = spyOnMethod(iterable, 'return');

    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        friendList: iterable,
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [],
      },
      pending: [{ id: '0', path: ['friendList'] }],
      hasNext: true,
    });

    const result2Promise = iterator.next();
    const returnPromise = iterator.return();

    const result2 = await result2Promise;
    expectJSON(result2).toDeepEqual({
      done: true,
      value: undefined,
    });
    await returnPromise;
    assert(returnSpy.callCount === 1);
  });
  it('Awaits stream source async iterable return before iterator return settles', async () => {
    const { promise: returnCleanup, resolve: resolveReturnCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const iterable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next: () =>
        new Promise(() => {
          /* never resolves */
        }),
      return: async () => {
        await returnCleanup;
        return {
          value: undefined,
          done: true,
        };
      },
    };
    const returnSpy = spyOnMethod(iterable, 'return');

    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        friendList: iterable,
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [],
      },
      pending: [{ id: '0', path: ['friendList'] }],
      hasNext: true,
    });

    const result2Promise = iterator.next();
    const returnPromise = iterator.return();
    let returnSettled = false;
    returnPromise.then(
      () => {
        returnSettled = true;
      },
      () => {
        returnSettled = true;
      },
    );

    await resolveOnNextTick();
    expect(returnSpy.callCount).to.equal(1);
    expect(returnSettled).to.equal(false);

    resolveReturnCleanup();

    const result2 = await result2Promise;
    expectJSON(result2).toDeepEqual({
      done: true,
      value: undefined,
    });
    await returnPromise;
  });
  it('Can return async iterable when underlying iterable does not have a return method', async () => {
    let index = 0;
    const iterable = {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const friend = friends[index++];
          if (friend == null) {
            return Promise.resolve({ done: true, value: undefined });
          }
          return Promise.resolve({ done: false, value: friend });
        },
      }),
    };

    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          name
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        friendList: iterable,
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [
          {
            id: '1',
            name: 'Luke',
          },
        ],
      },
      pending: [{ id: '0', path: ['friendList'] }],
      hasNext: true,
    });

    await iterator.return();

    const result2 = await iterator.next();
    expectJSON(result2).toDeepEqual({
      done: true,
      value: undefined,
    });
  });
  it('Returns underlying async iterables when returned generator is thrown', async () => {
    let index = 0;
    const iterable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        const friend = friends[index++];
        if (friend == null) {
          return Promise.resolve({ done: true, value: undefined });
        }
        return Promise.resolve({ done: false, value: friend });
      },
      return() {
        /* noop */
      },
    };
    const returnSpy = spyOnMethod(iterable, 'return');
    const document = parse(`
      query {
        friendList @stream(initialCount: 1) {
          ... @defer {
            name
          }
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        friendList: iterable,
      },
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [
          {
            id: '1',
          },
        ],
      },
      pending: [
        { id: '0', path: ['friendList', 0] },
        { id: '1', path: ['friendList'] },
      ],
      hasNext: true,
    });

    await expectPromise(iterator.throw(new Error('bad'))).toRejectWith('bad');

    const result2 = await iterator.next();
    expectJSON(result2).toDeepEqual({
      done: true,
      value: undefined,
    });

    assert(returnSpy.callCount === 1);
  });
  it('Returns underlying async iterables when resource is disposed before source completion', async () => {
    const iterable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        return new Promise(() => {
          /* never resolves */
        });
      },
      return() {
        /* noop */
      },
    };
    const returnSpy = spyOnMethod(iterable, 'return');

    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        friendList: iterable,
      },
    });
    assert('initialResult' in executeResult);

    await withAsyncUsing(
      executeResult.subsequentResults[Symbol.asyncIterator](),
      (iterator) => {
        assert(iterator != null);

        const result1 = executeResult.initialResult;
        expectJSON(result1).toDeepEqual({
          data: {
            friendList: [],
          },
          pending: [{ id: '0', path: ['friendList'] }],
          hasNext: true,
        });
      },
    );

    assert(returnSpy.callCount === 1);
  });

  it('Does not return underlying async iterables when resource is disposed after source completion', async () => {
    let index = 0;
    const values = [friends[0]];
    const iterable = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        const friend = values[index++];
        if (friend == null) {
          return Promise.resolve({ done: true, value: undefined });
        }
        return Promise.resolve({ done: false, value: friend });
      },
      return() {
        /* noop */
      },
    };
    const returnSpy = spyOnMethod(iterable, 'return');

    const document = parse(`
      query {
        friendList @stream(initialCount: 0) {
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        friendList: iterable,
      },
    });
    assert('initialResult' in executeResult);

    await withAsyncUsing(
      executeResult.subsequentResults[Symbol.asyncIterator](),
      async (iterator) => {
        const result1 = executeResult.initialResult;
        expectJSON(result1).toDeepEqual({
          data: {
            friendList: [],
          },
          pending: [{ id: '0', path: ['friendList'] }],
          hasNext: true,
        });

        expectJSON(await iterator.next()).toDeepEqual({
          done: false,
          value: {
            incremental: [
              {
                items: [{ id: '1' }],
                id: '0',
              },
            ],
            completed: [{ id: '0' }],
            hasNext: false,
          },
        });
      },
    );

    assert(!returnSpy.callCount);
  });
  it('limits stream batches to the default capacity (100)', async () => {
    const document = parse(`
      query {
        friendList @stream {
          id
        }
      }
    `);

    const executeResult = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        async *friendList() {
          for (let i = 0; i < 101; i++) {
            // eslint-disable-next-line no-await-in-loop
            yield await Promise.resolve(friends[i % 3]);
          }
        },
      },
      enableEarlyExecution: true,
    });
    assert('initialResult' in executeResult);
    const iterator = executeResult.subsequentResults[Symbol.asyncIterator]();

    const result1 = executeResult.initialResult;
    expectJSON(result1).toDeepEqual({
      data: {
        friendList: [],
      },
      pending: [{ id: '0', path: ['friendList'] }],
      hasNext: true,
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });

    const result2 = await iterator.next();
    expectJSON(result2).toDeepEqual({
      done: false,
      value: {
        incremental: [
          {
            items: Array.from({ length: 100 }, (_, i) => ({
              id: ((i % 3) + 1).toString(),
            })),
            id: '0',
          },
        ],
        hasNext: true,
      },
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });

    const result3 = await iterator.next();
    expectJSON(result3).toDeepEqual({
      done: false,
      value: {
        incremental: [
          {
            items: [{ id: '2' }],
            id: '0',
          },
        ],
        completed: [{ id: '0' }],
        hasNext: false,
      },
    });

    const result4 = await iterator.next();
    expectJSON(result4).toDeepEqual({
      done: true,
      value: undefined,
    });
  });
});

describe('Execute: stream directive (cancellation)', () => {
  it('should stop streamed execution when aborted', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          items @stream
        }
      }
    `);

    const resultPromise = (async () => {
      const result = await experimentalExecuteIncrementally({
        schema: cancellationSchema,
        document,
        rootValue: {
          todo: {
            id: '1',
            items: [Promise.resolve('item')],
          },
        },
        abortSignal: abortController.signal,
      });

      if ('initialResult' in result) {
        for await (const _patch of result.subsequentResults) {
          // Consume to surface cancellation.
        }
      }
      return result;
    })();

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('cancels streaming when aborted during async iterator next', async () => {
    const abortController = new AbortController();
    const document = parse('{ scalarList @stream(initialCount: 0) }');

    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: nextReturned, resolve: resolveNextReturned } =
      promiseWithResolvers<IteratorResult<unknown>>();
    let done = false;
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (done) {
          return Promise.resolve({ value: undefined, done: true });
        }
        done = true;
        resolveNextStarted();
        return nextReturned;
      },
    };

    const result = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        scalarList: () => asyncIterator,
      },
      abortSignal: abortController.signal,
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    const nextPromise = iterator.next();
    await nextStarted;
    abortController.abort();

    resolveNextReturned({ value: 'value', done: false });
    await expectPromise(nextPromise).toRejectWith('This operation was aborted');
  });

  it('waits for async stream source return cleanup before abort cancellation settles', async () => {
    const abortController = new AbortController();
    const document = parse('{ scalarList @stream(initialCount: 0) }');

    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: returnCleanup, resolve: resolveReturnCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    let done = false;
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (done) {
          return Promise.resolve({ value: undefined, done: true });
        }
        done = true;
        resolveNextStarted();
        return new Promise<IteratorResult<unknown>>(() => {
          /* never resolves */
        });
      },
      async return() {
        await returnCleanup;
        return { value: undefined, done: true };
      },
    };
    const returnSpy = spyOnMethod(asyncIterator, 'return');

    const result = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        scalarList: () => asyncIterator,
      },
      abortSignal: abortController.signal,
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    const nextPromise = iterator.next();
    let nextPromiseSettled = false;
    nextPromise.then(
      () => {
        nextPromiseSettled = true;
      },
      () => {
        nextPromiseSettled = true;
      },
    );
    await nextStarted;

    abortController.abort();
    await resolveOnNextTick();
    expect(returnSpy.callCount).to.equal(1);
    expect(nextPromiseSettled).to.equal(false);

    resolveReturnCleanup();
    await expectPromise(nextPromise).toRejectWith('This operation was aborted');
    expect(nextPromiseSettled).to.equal(true);
  });

  it('waits for async deferred nested stream item cleanup before abort cancellation settles', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todos @stream(initialCount: 0) {
          id
          ... @defer {
            author {
              id
            }
            items @stream(initialCount: 0)
          }
        }
      }
    `);

    const { promise: todosNextStarted, resolve: resolveTodosNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: idStarted, resolve: resolveIdStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: itemsNextStarted, resolve: resolveItemsNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: authorStarted, resolve: resolveAuthorStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: idPromise } = promiseWithResolvers<string>();
    const { promise: authorPromise } = promiseWithResolvers<{ id: string }>();
    const { promise: itemsReturnCleanup, resolve: resolveItemsReturnCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const never = new Promise<IteratorResult<unknown>>(() => {
      /* never resolves */
    });

    let yieldedTodo = false;
    const itemsAsyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        resolveItemsNextStarted();
        return never;
      },
      async return() {
        await itemsReturnCleanup;
        return { value: undefined, done: true };
      },
    };
    const itemsReturnSpy = spyOnMethod(itemsAsyncIterator, 'return');
    const todosAsyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (yieldedTodo) {
          return never;
        }
        yieldedTodo = true;
        resolveTodosNextStarted();
        return Promise.resolve({
          value: {
            id() {
              resolveIdStarted();
              return idPromise;
            },
            author() {
              resolveAuthorStarted();
              return authorPromise;
            },
            items() {
              return itemsAsyncIterator;
            },
          },
          done: false,
        });
      },
    };

    const result = await experimentalExecuteIncrementally({
      schema: cancelStreamSchema,
      document,
      rootValue: {
        todos: () => todosAsyncIterator,
      },
      abortSignal: abortController.signal,
      enableEarlyExecution: true,
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    const nextPromise = iterator.next();
    let nextPromiseSettled = false;
    nextPromise.then(
      () => {
        nextPromiseSettled = true;
      },
      () => {
        nextPromiseSettled = true;
      },
    );

    await todosNextStarted;
    await idStarted;
    await authorStarted;
    await itemsNextStarted;

    abortController.abort();
    await resolveOnNextTick();

    expect(itemsReturnSpy.callCount).to.equal(1);
    expect(nextPromiseSettled).to.equal(false);

    resolveItemsReturnCleanup();
    await expectPromise(nextPromise).toRejectWith('This operation was aborted');
    expect(nextPromiseSettled).to.equal(true);
  });

  it('cancels streaming when aborted while item promise is pending', async () => {
    const abortController = new AbortController();
    const document = parse('{ scalarList @stream(initialCount: 0) }');

    const { promise: itemPromise, resolve: resolveItem } =
      promiseWithResolvers<string>();
    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    let done = false;
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (done) {
          return Promise.resolve({ value: undefined, done: true });
        }
        done = true;
        resolveNextStarted();
        return Promise.resolve({ value: itemPromise, done: false });
      },
    };

    const result = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        scalarList: () => asyncIterator,
      },
      abortSignal: abortController.signal,
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    const nextPromise = iterator.next();
    await nextStarted;
    abortController.abort();

    resolveItem('value');
    await expectPromise(nextPromise).toRejectWith('This operation was aborted');
  });

  it('cancels pending stream item executors with deferred work when consumer cancels', async () => {
    const document = parse(`
      query {
        todos @stream(initialCount: 0) {
          id
          ... @defer {
            author {
              id
            }
          }
        }
      }
    `);

    const { promise: itemPromise, resolve: resolveItem } =
      promiseWithResolvers<{
        id: string;
        author: () => { id: string };
      }>();
    const { promise: secondNextStarted, resolve: resolveSecondNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    let firstCall = true;

    const todos = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (firstCall) {
          firstCall = false;
          return Promise.resolve({
            value: itemPromise,
            done: false,
          });
        }
        resolveSecondNextStarted();
        return new Promise<IteratorResult<unknown>>(() => {
          /* never resolves */
        });
      },
      return() {
        return Promise.resolve({ value: undefined, done: true });
      },
    };

    const sourceReturnSpy = spyOnMethod(todos, 'return');

    const result = await experimentalExecuteIncrementally({
      schema: cancelStreamSchema,
      document,
      rootValue: { todos },
      enableEarlyExecution: true,
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    const nextPromise = iterator.next();

    await secondNextStarted;
    await expectPromise(iterator.return()).toResolve();
    await expectPromise(nextPromise).toResolve();
    expect(sourceReturnSpy.callCount).to.equal(1);

    const todo = {
      id: 'todo',
      author: () => ({ id: 'author' }),
    };

    const deferredAuthorSpy = spyOnMethod(todo, 'author');

    resolveItem(todo);
    await resolveOnNextTick();
    await resolveOnNextTick();
    expect(deferredAuthorSpy.callCount).to.equal(0);
  });

  it('cancels pending items after early execution exhausts the stream source', async () => {
    const item = promiseWithResolvers<{ name: () => string }>();
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ friendList @stream { name } }'),
      rootValue: { friendList: [item.promise] },
      enableEarlyExecution: true,
    });
    assert('initialResult' in result);
    await result.subsequentResults.return();
    const value = { name: () => 'late' };
    const name = spyOnMethod(value, 'name');
    item.resolve(value);
    await resolveOnNextTick();
    expect(name.callCount).to.equal(0);
  });

  it('stops completing items when the stream queue is back-pressured and the consumer cancels', async () => {
    const reachedCapacity = promiseWithResolvers<undefined>();
    let completed = 0;
    const friend = {
      name() {
        if (++completed === 100) {
          reachedCapacity.resolve(undefined);
        }
        return 'friend';
      },
    };
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ friendList @stream { name } }'),
      rootValue: { friendList: Array<typeof friend>(101).fill(friend) },
      enableEarlyExecution: true,
    });
    assert('initialResult' in result);
    await reachedCapacity.promise;
    const stream = result.subsequentResults[Symbol.asyncIterator]();
    await expectPromise(stream.return()).toResolve();
    expect(completed).to.equal(100);
  });

  it('cancels tasks and streams when aborted before initial execution finishes', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          items @stream(initialCount: 0)
          ... @defer {
            author {
              id
            }
          }
        }
        blocker
      }
    `);

    const { promise: blockerPromise, resolve: resolveBlocker } =
      promiseWithResolvers<string>();
    const { promise: blockerStarted, resolve: resolveBlockerStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: itemsStarted, resolve: resolveItemsStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();

    const resultPromise = experimentalExecuteIncrementally({
      schema: cancellationSchema,
      document,
      abortSignal: abortController.signal,
      rootValue: {
        blocker() {
          resolveBlockerStarted();
          return blockerPromise;
        },
        todo: {
          id: 'todo',
          items() {
            resolveItemsStarted();
            return ['a', 'b'];
          },
          author() {
            return { id: 'author' };
          },
        },
      },
    });

    await itemsStarted;
    await blockerStarted;

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );

    resolveBlocker('done');
  });

  it('cancels async stream source cleanup when aborted before initial execution finishes', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          items @stream(initialCount: 0)
        }
        blocker
      }
    `);

    const { promise: blockerPromise, resolve: resolveBlocker } =
      promiseWithResolvers<string>();
    const { promise: blockerStarted, resolve: resolveBlockerStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: itemsStarted, resolve: resolveItemsStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: returnCleanup, resolve: resolveReturnCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const never = new Promise<IteratorResult<string>>(() => {
      /* never resolves */
    });
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        return never;
      },
      async return() {
        await returnCleanup;
        return { value: undefined, done: true };
      },
    };
    const sourceReturnSpy = spyOnMethod(asyncIterator, 'return');

    const resultPromise = experimentalExecuteIncrementally({
      schema: cancellationSchema,
      document,
      abortSignal: abortController.signal,
      rootValue: {
        blocker() {
          resolveBlockerStarted();
          return blockerPromise;
        },
        todo: {
          id: 'todo',
          items() {
            resolveItemsStarted();
            return asyncIterator;
          },
        },
      },
    });

    await itemsStarted;
    await blockerStarted;

    abortController.abort();
    await resolveOnNextTick();

    expect(sourceReturnSpy.callCount).to.equal(1);
    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );

    resolveReturnCleanup();
    resolveBlocker('done');
    await resolveOnNextTick();
  });

  it('should ignore repeated cancellation attempts during incremental execution', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          items @stream(initialCount: 0)
          ... @defer {
            author {
              id
            }
          }
        }
      }
    `);

    let nextPromiseResolved = false;
    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: nextPromise, resolve: resolveNext } =
      promiseWithResolvers<IteratorResult<string>>();
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        if (nextPromiseResolved) {
          return Promise.resolve({ value: undefined, done: true });
        }
        nextPromiseResolved = true;
        resolveNextStarted();
        return nextPromise;
      },
      return() {
        return Promise.resolve({ value: undefined, done: true });
      },
    };
    const streamReturnSpy = spyOnMethod(asyncIterator, 'return');

    const { promise: authorStarted, resolve: resolveAuthorStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const { promise: authorPromise, resolve: resolveAuthor } =
      promiseWithResolvers<{ id: string }>();
    const rootValue = {
      todo: {
        id: 'todo',
        items: () => asyncIterator,
        author() {
          resolveAuthorStarted();
          return authorPromise;
        },
      },
    };

    const result = await experimentalExecuteIncrementally({
      schema: cancellationSchema,
      document,
      rootValue,
      enableEarlyExecution: true,
      abortSignal: abortController.signal,
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    const nextResultPromise = iterator.next();

    await authorStarted;
    await nextStarted;

    abortController.abort();
    await resolveOnNextTick();

    await expectPromise(nextResultPromise).toRejectWith(
      'This operation was aborted',
    );
    await resolveOnNextTick();
    const followUp = await iterator.next();
    expect(followUp.done).to.equal(true);
    expect(streamReturnSpy.callCount).to.equal(1);

    abortController.abort();
    await resolveOnNextTick();

    expect(streamReturnSpy.callCount).to.equal(1);

    resolveNext({ value: 'value', done: false });
    resolveAuthor({ id: 'author' });
  });

  it('cancels stream item executors with deferred work and nested streams', async () => {
    const document = parse(`
      query {
        todos @stream(initialCount: 0) {
          id
          items @stream(initialCount: 0)
          ... @defer {
            author {
              id
            }
          }
        }
      }
    `);

    const { promise: idPromise, resolve: resolveId } =
      promiseWithResolvers<string>();
    const { promise: idStarted, resolve: resolveIdStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();

    const result = await experimentalExecuteIncrementally({
      schema: cancelStreamSchema,
      document,
      enableEarlyExecution: true,
      rootValue: {
        todos: [
          {
            id() {
              resolveIdStarted();
              return idPromise;
            },
            items: ['a'],
            author: { id: 'author' },
          },
        ],
      },
    });
    assert('initialResult' in result);

    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    await idStarted;
    await expectPromise(iterator.return()).toResolve();
    await resolveOnNextTick();

    resolveId('todo');
    await resolveOnNextTick();
  });

  it('stops streaming when a pending stream item resolves after cancellation', async () => {
    const document = parse('{ scalarList @stream(initialCount: 0) }');
    const { promise: itemPromise, resolve: resolveItem } =
      promiseWithResolvers<string>();
    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    let done = false;
    const iterator = {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        if (done) {
          return { value: undefined, done: true };
        }
        done = true;
        resolveNextStarted();
        return { value: itemPromise, done: false };
      },
    };

    const result = await experimentalExecuteIncrementally({
      schema,
      document,
      rootValue: {
        scalarList: () => iterator,
      },
    });
    assert('initialResult' in result);

    const stream = result.subsequentResults[Symbol.asyncIterator]();
    const nextPromise = stream.next();

    await nextStarted;
    const returnPromise = stream.return();
    await resolveOnNextTick();

    resolveItem('value');

    await expectPromise(returnPromise).toResolve();
    await expectPromise(nextPromise).toResolve();
  });
});
