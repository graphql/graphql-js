import { getEventListeners } from 'node:events';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { assert, expect } from 'chai';

import { expectEqualPromisesOrValues } from '../../__testUtils__/expectEqualPromisesOrValues.ts';
import { expectJSON } from '../../__testUtils__/expectJSON.ts';
import { expectPromise } from '../../__testUtils__/expectPromise.ts';
import { expectToThrow } from '../../__testUtils__/expectToThrow.ts';
import { resolveOnNextTick } from '../../__testUtils__/resolveOnNextTick.ts';
import { spyOnMethod } from '../../__testUtils__/spyOn.ts';

import { isAsyncIterable } from '../../jsutils/isAsyncIterable.ts';
import { isPromise } from '../../jsutils/isPromise.ts';
import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';

import { parse } from '../../language/parser.ts';

import type { GraphQLResolveInfo } from '../../type/definition.ts';
import {
  GraphQLInterfaceType,
  GraphQLNonNull,
  GraphQLObjectType,
} from '../../type/definition.ts';
import { GraphQLString } from '../../type/scalars.ts';
import { GraphQLSchema } from '../../type/schema.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { AbortedGraphQLExecutionError } from '../AbortedGraphQLExecutionError.ts';
import {
  execute,
  executeSync,
  experimentalExecuteIncrementally,
  subscribe,
} from '../execute.ts';
import { legacyExecuteIncrementally } from '../legacyIncremental/legacyExecuteIncrementally.ts';

const schema = buildSchema(`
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
    aborter: String
  }

  type Mutation {
    foo: String
    bar: String
  }

  type Subscription {
    foo: String
  }
`);

function subscribeToFoo(foo: unknown, abortSignal?: AbortSignal) {
  return subscribe({
    schema,
    document: parse('subscription { foo }'),
    rootValue: { foo },
    abortSignal,
  });
}

function asyncList<T>(
  next: () => Promise<IteratorResult<T>>,
  onReturn?: () => void,
) {
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    next,
    return() {
      onReturn?.();
      return Promise.resolve({ done: true as const, value: undefined });
    },
  };
}

async function expectPendingListCleanup(
  cause: 'sibling failure' | 'external abort',
) {
  const controller = new AbortController();
  const pending = promiseWithResolvers<IteratorResult<unknown>>();
  const lateItem = promiseWithResolvers<string>();
  const observed = spyOnMethod(lateItem.promise, 'then');
  const iterator = asyncList(() => pending.promise);
  const returned = spyOnMethod(iterator, 'return');
  const next = spyOnMethod(iterator, 'next');
  const failure = promiseWithResolvers<string>();
  const result = execute({
    schema: buildSchema('type Query { items: [String!] required: String! }'),
    document: parse('{ items required }'),
    abortSignal: controller.signal,
    rootValue: { items: iterator, required: failure.promise },
  });
  if (cause === 'external abort') {
    controller.abort();
    await expectPromise(result).toRejectWith('This operation was aborted');
    failure.resolve('ok');
  } else {
    failure.reject(new Error('required'));
    expectJSON(await result).toDeepEqual({
      data: null,
      errors: [
        {
          message: 'required',
          locations: [{ line: 1, column: 9 }],
          path: ['required'],
        },
      ],
    });
  }
  expect(returned.callCount).to.equal(1);
  pending.resolve({ done: false, value: lateItem.promise });
  await resolveOnNextTick();
  expect(observed.callCount).to.equal(1);
  lateItem.reject(new Error('late item'));
  expect(next.callCount).to.equal(1);
  expect(returned.callCount).to.equal(1);
}

type ExecuteIncrementally =
  | typeof experimentalExecuteIncrementally
  | typeof legacyExecuteIncrementally;

function* abortOnFinalPull(controller: AbortController) {
  yield 'item';
  controller.abort();
}

function expectNoReturnAfterFinalStreamPull(
  executeIncrementally: ExecuteIncrementally,
) {
  const controller = new AbortController();
  const items = abortOnFinalPull(controller);
  const returned = spyOnMethod(items, 'return');
  expect(() =>
    executeIncrementally({
      schema,
      document: parse('{ todo { items @stream(initialCount: 1) } }'),
      rootValue: { todo: { items } },
      abortSignal: controller.signal,
    }),
  ).to.throw('This operation was aborted');
  expect(returned.callCount).to.equal(0);
}

async function expectResolverAbortReason(
  executeIncrementally: ExecuteIncrementally,
  source: 'signal' | 'throw',
) {
  const reason = new Error('caller stopped');
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  const result = await executeIncrementally({
    schema,
    document: parse('{ aborter ... @defer { blocker } }'),
    abortSignal: controller.signal,
    hooks:
      source === 'throw' ? { asyncWorkFinished: () => undefined } : undefined,
    fieldResolver(_source, _args, _context, info) {
      signal = info.getAbortSignal();
      return 'ready';
    },
  });
  assert('initialResult' in result && signal);
  expect(signal.aborted).to.equal(false);
  if (source === 'signal') {
    controller.abort(reason);
  } else {
    await expectPromise(result.subsequentResults.throw(reason)).toRejectWith(
      reason.message,
    );
  }
  expect(signal.reason).to.equal(reason);
}

async function expectUnpublishedWorkClosed(source: string) {
  const schemaWithRows = buildSchema(`
    type Query { row: Row rows: [Row] }
    type Row { items: [String] author: Author }
    type Author { name: String }
  `);
  const pending = promiseWithResolvers<IteratorResult<string>>();
  const author = promiseWithResolvers<unknown>();
  const finished = promiseWithResolvers<undefined>();
  const items = asyncList(
    () => pending.promise,
    () => pending.resolve({ done: true, value: undefined }),
  );
  const next = spyOnMethod(items, 'next');
  const closed = spyOnMethod(items, 'return');
  const row = { items, author: author.promise };
  const result = await experimentalExecuteIncrementally({
    schema: schemaWithRows,
    document: parse(source),
    rootValue: { row, rows: [row] },
    enableEarlyExecution: true,
    hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
  });
  assert('initialResult' in result);
  // Let the eager parent finish while the nested stream is waiting.
  await setImmediate();
  expect(next.callCount).to.equal(1);
  await result.subsequentResults.return();
  const user = { name: () => 'Luke' };
  const name = spyOnMethod(user, 'name');
  author.resolve(user);
  expect(closed.callCount).to.equal(1);
  await finished.promise;
  expect(name.callCount).to.equal(0);
}

async function expectDeferredResolverStopped(source: string) {
  const controller = new AbortController();
  const blocker = promiseWithResolvers<string>();
  const author = promiseWithResolvers<unknown>();
  const finished = promiseWithResolvers<undefined>();
  const user = { name: () => 'Luke' };
  const name = spyOnMethod(user, 'name');
  const result = experimentalExecuteIncrementally({
    schema,
    document: parse(source),
    abortSignal: controller.signal,
    enableEarlyExecution: true,
    rootValue: {
      blocker: blocker.promise,
      todo: {
        id: '1',
        author() {
          controller.abort();
          return author.promise;
        },
      },
    },
    hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
  });

  await expectPromise(result).toRejectWith('This operation was aborted');
  author.resolve(user);
  blocker.resolve('done');
  await finished.promise;
  expect(name.callCount).to.equal(0);
}

async function expectNulledRowsClosed(selection: string) {
  const schemaWithRows = buildSchema(`
    type Query { rows: [Row] blocker: String }
    type Row { items: [String] required: String! }
  `);
  const first = makeRow();
  const second = makeRow();
  const later = promiseWithResolvers<unknown>();
  const blocker = promiseWithResolvers<string>();
  const result = experimentalExecuteIncrementally({
    schema: schemaWithRows,
    document: parse(`{ rows { required ${selection} } blocker }`),
    rootValue: {
      rows: [first.value, later.promise],
      blocker: blocker.promise,
    },
    enableEarlyExecution: true,
  });

  const firstCount = await first.fail();
  later.resolve(second.value);
  const secondCount = await second.fail();
  blocker.resolve('ok');
  expectJSON(await result).toDeepEqual({
    data: { rows: [null, null], blocker: 'ok' },
    errors: [0, 1].map((index) => ({
      message: 'Cannot return null for non-nullable field Row.required.',
      locations: [{ line: 1, column: 10 }],
      path: ['rows', index, 'required'],
    })),
  });
  expect([firstCount, secondCount]).to.deep.equal([1, 1]);

  function makeRow() {
    const required = promiseWithResolvers<string | null>();
    const started = promiseWithResolvers<undefined>();
    const pull = promiseWithResolvers<IteratorResult<string>>();
    const items = asyncList(
      () => {
        started.resolve(undefined);
        return pull.promise;
      },
      () => pull.resolve({ done: true, value: undefined }),
    );
    const closed = spyOnMethod(items, 'return');
    return {
      value: { required: required.promise, items },
      async fail() {
        await started.promise;
        required.resolve(null);
        await setImmediate();
        return closed.callCount;
      },
    };
  }
}

function executeAbortingMutation(foo: string | Promise<string>, reason: Error) {
  const controller = new AbortController();
  return execute({
    schema,
    document: parse('mutation { foo bar skipped: foo }'),
    rootValue: {
      foo,
      bar() {
        controller.abort(reason);
        return 'done';
      },
    },
    abortSignal: controller.signal,
  });
}

async function expectCompletedMutationFields(error: unknown, reason: Error) {
  assert(error instanceof AbortedGraphQLExecutionError);
  expect(error.cause).to.equal(reason);
  expectJSON(await error.abortedResult).toDeepEqual({
    data: { foo: 'saved', bar: 'done', skipped: null },
    errors: [
      {
        message: 'Aborted!',
        locations: [{ line: 1, column: 20 }],
        path: ['skipped'],
      },
    ],
  });
}

async function expectLateListTracked(source: 'field' | 'list item') {
  const late = promiseWithResolvers<unknown>();
  const item = promiseWithResolvers<string>();
  const finished = promiseWithResolvers<undefined>();
  const onFinished = spyOnMethod(finished, 'resolve');
  const response = await execute({
    schema: buildSchema(
      `type Query { late: ${source === 'list item' ? '[[String]]' : '[String]'} required: String! }`,
    ),
    document: parse('{ late required }'),
    rootValue: {
      late: source === 'list item' ? [late.promise] : late.promise,
      required: null,
    },
    hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
  });
  late.resolve([item.promise]);
  await setImmediate();
  expect(onFinished.callCount).to.equal(0);
  item.resolve('done');
  await finished.promise;
  expectJSON(response).toDeepEqual({
    data: null,
    errors: [
      {
        message: 'Cannot return null for non-nullable field Query.required.',
        locations: [{ line: 1, column: 8 }],
        path: ['required'],
      },
    ],
  });
}

describe('Execute: Cancellation', () => {
  describe('cancelling unpublished nested work', () => {
    it('closes nested work in a buffered stream item', () =>
      expectUnpublishedWorkClosed(
        '{ rows @stream { items @stream ... @defer { author { name } } } }',
      ));

    it('closes nested work in a deferred fragment', () =>
      expectUnpublishedWorkClosed(
        '{ ... @defer { row { items @stream ... @defer { author { name } } } } }',
      ));
  });

  it('keeps a published nested stream running when the outer stream fails', async () => {
    const failRows = promiseWithResolvers<never>();
    const item = promiseWithResolvers<string>();
    const result = await experimentalExecuteIncrementally({
      schema: buildSchema(
        'type Query { rows: [Row] } type Row { items: [String] }',
      ),
      document: parse('{ rows @stream { items @stream } }'),
      rootValue: { rows: rows() },
      enableEarlyExecution: true,
    });
    assert('subsequentResults' in result);
    const { subsequentResults } = result;

    await subsequentResults.next(); // Publish the row and its nested stream.
    failRows.reject(new Error('outer stream failed'));
    await subsequentResults.next(); // Deliver the outer stream error.
    item.resolve('item');

    expectJSON(await subsequentResults.next()).toDeepEqual({
      done: false,
      value: {
        hasNext: false,
        incremental: [{ id: '1', items: ['item'] }],
        completed: [{ id: '1' }],
      },
    });

    async function* rows() {
      yield { items: [item.promise] };
      await failRows.promise;
    }
  });

  it('closes the nested stream of a buffered row when an earlier row fails', async () => {
    const firstItem = promiseWithResolvers<string>();
    const secondRow = promiseWithResolvers<never>();
    const started = promiseWithResolvers<undefined>();
    const pending = promiseWithResolvers<IteratorResult<string>>();
    const items = asyncList(
      () => {
        started.resolve(undefined);
        return pending.promise;
      },
      () => pending.resolve({ done: true, value: undefined }),
    );
    const closed = spyOnMethod(items, 'return');
    const result = await experimentalExecuteIncrementally({
      schema: buildSchema(
        'type Query { rows: [Row!] } type Row { items: [String] }',
      ),
      document: parse('{ rows @stream { items @stream } }'),
      rootValue: {
        rows: [{ items: [firstItem.promise] }, secondRow.promise, { items }],
      },
      enableEarlyExecution: true,
    });
    assert('subsequentResults' in result);
    const { subsequentResults } = result;
    await started.promise;
    await subsequentResults.next(); // Only the first row can be delivered.

    secondRow.reject(new Error('second row failed'));
    await subsequentResults.next();
    expect(closed.callCount).to.equal(1);

    firstItem.resolve('item');
    expectJSON(await subsequentResults.next()).toDeepEqual({
      done: false,
      value: {
        hasNext: false,
        incremental: [{ id: '1', items: ['item'] }],
        completed: [{ id: '1' }],
      },
    });
  });

  it('stops a pending stream item when its source iterator throws', async () => {
    const row = promiseWithResolvers<unknown>();
    const result = await experimentalExecuteIncrementally({
      schema: buildSchema(
        'type Query { rows: [Row] } type Row { name: String }',
      ),
      document: parse('{ rows @stream { name } }'),
      rootValue: { rows: rows() },
      enableEarlyExecution: true,
    });
    assert('subsequentResults' in result);
    // Let the producer fail while the first item is still pending.
    await setImmediate();
    const user = { name: () => 'Luke' };
    const name = spyOnMethod(user, 'name');
    row.resolve(user);

    expectJSON(await result.subsequentResults.next()).toDeepEqual({
      done: false,
      value: {
        hasNext: false,
        completed: [{ id: '0', errors: [{ message: 'source failed' }] }],
      },
    });
    expect(name.callCount).to.equal(0);

    function* rows() {
      yield row.promise;
      throw new Error('source failed');
    }
  });

  describe('cancellation during deferred resolver startup', () => {
    it('stops a resolver deferred inside an object', () =>
      expectDeferredResolverStopped(
        '{ blocker todo { ... @defer { author { name } } ... @defer { id } } }',
      ));

    it('stops a resolver deferred at the root', () =>
      expectDeferredResolverStopped(
        '{ blocker ... @defer { todo { author { name } } } ... @defer { todo { id } } }',
      ));
  });

  it('skips remaining deferred groups after a resolver cancels execution', async () => {
    const controller = new AbortController();
    const blocker = promiseWithResolvers<string>();
    const todo = {
      author() {
        controller.abort();
        return null;
      },
      id: () => '1',
    };
    const id = spyOnMethod(todo, 'id');
    const result = experimentalExecuteIncrementally({
      schema,
      document: parse(`{
        blocker
        ... @defer { todo { author { name } } }
        ... @defer { todo { id } }
      }`),
      rootValue: { todo, blocker: blocker.promise },
      enableEarlyExecution: true,
      abortSignal: controller.signal,
    });
    await expectPromise(result).toRejectWith('This operation was aborted');
    blocker.resolve('done');
    expect(id.callCount).to.equal(0);
  });

  it('skips remaining sibling resolvers after a field cancels execution', () => {
    const controller = new AbortController();
    const root = {
      aborter() {
        controller.abort();
        return 'done';
      },
      blocker: () => 'unexpected',
    };
    let caught: unknown;
    try {
      execute({
        schema,
        document: parse('{ aborter blocker unknownField }'),
        rootValue: root,
        abortSignal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }

    assert(caught instanceof AbortedGraphQLExecutionError);
    expectJSON(caught.abortedResult).toDeepEqual({
      data: { aborter: 'done', blocker: null },
      errors: [
        {
          message: 'Aborted!',
          locations: [{ line: 1, column: 11 }],
          path: ['blocker'],
        },
      ],
    });
  });

  it('detaches the external abort listener while a resolver is still pending', async () => {
    const controller = new AbortController();
    const pending = promiseWithResolvers<string>();
    const result = execute({
      schema,
      document: parse('{ blocker }'),
      abortSignal: controller.signal,
      rootValue: { blocker: pending.promise },
    });

    expect(getEventListeners(controller.signal, 'abort')).to.have.lengthOf(1);
    controller.abort();
    expect(getEventListeners(controller.signal, 'abort')).to.have.lengthOf(0);
    pending.resolve('done');
    await expectPromise(result).toRejectWith('This operation was aborted');
  });

  it('returns an aborted signal when first requested after synchronous execution', () => {
    let info: GraphQLResolveInfo | undefined;
    executeSync({
      schema,
      document: parse('{ blocker }'),
      rootValue: {
        blocker(
          _args: unknown,
          _context: unknown,
          resolveInfo: GraphQLResolveInfo,
        ) {
          info = resolveInfo;
          return 'done';
        },
      },
    });

    const signal = info?.getAbortSignal();
    assert(signal instanceof AbortSignal);
    expect(signal.aborted).to.equal(true);
    expect(signal.reason).to.have.property('name', 'AbortError');
    expect(info?.getAbortSignal()).to.equal(signal);
  });

  it('retains the cancellation reason until a resolver first requests its signal', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const pending = promiseWithResolvers<string>();
    let info: GraphQLResolveInfo | undefined;
    const result = execute({
      schema,
      document: parse('{ blocker }'),
      abortSignal: controller.signal,
      rootValue: {
        blocker(
          _args: unknown,
          _context: unknown,
          resolveInfo: GraphQLResolveInfo,
        ) {
          info = resolveInfo;
          return pending.promise;
        },
      },
    });

    controller.abort(reason);
    pending.resolve('done');
    await expectPromise(result).toRejectWith('cancelled');
    const signal = info?.getAbortSignal();
    assert(signal instanceof AbortSignal);
    expect(signal.aborted).to.equal(true);
    expect(signal.reason).to.equal(reason);
  });

  it('should stop the execution when aborted during object field completion', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          author {
            id
          }
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: async () =>
          Promise.resolve({
            id: '1',
            /* node:coverage ignore next */
            author: () => expect.fail('Should not be called'),
          }),
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should provide access to the abort signal within resolvers', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
        }
      }
    `);

    let aborted = false;
    const cancellableAsyncFn = async (abortSignal: AbortSignal) => {
      if (abortSignal.aborted) {
        aborted = true;
      } else {
        abortSignal.addEventListener('abort', () => {
          aborted = true;
        });
      }
      await resolveOnNextTick();
      throw Error('some random other error that does not show up in response');
    };

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: {
          id: (_args: any, _context: any, info: GraphQLResolveInfo) => {
            const abortSignal = info.getAbortSignal();
            assert(abortSignal instanceof AbortSignal);
            return cancellableAsyncFn(abortSignal);
          },
        },
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
    expect(aborted).to.equal(true);
  });

  it('should stop the execution when aborted during object field completion with a custom error', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          author {
            id
          }
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: async () =>
          Promise.resolve({
            id: '1',
            /* node:coverage ignore next */
            author: () => expect.fail('Should not be called'),
          }),
      },
    });

    abortController.abort(new Error('Custom abort error'));

    await expectPromise(resultPromise).toRejectWith('Custom abort error');
  });

  it('rejects with the aborted execution error while initial result is pending', async () => {
    const abortController = new AbortController();
    const abortReason = new Error('Custom abort error');
    const { promise: fieldValue, resolve: resolveFieldValue } =
      promiseWithResolvers<string>();
    const { promise: fieldStarted, resolve: resolveFieldStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const document = parse(`
      query {
        blocker
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        blocker: () => {
          resolveFieldStarted(undefined);
          return fieldValue;
        },
      },
    });

    await fieldStarted;
    abortController.abort(abortReason);

    const caughtError =
      await expectPromise(resultPromise).toRejectWith('Custom abort error');

    assert(caughtError instanceof AbortedGraphQLExecutionError);
    expect(caughtError.cause).to.equal(abortReason);
    assert(isPromise(caughtError.abortedResult));

    let resultSettled = false;
    const promisedResult = caughtError.abortedResult.then((result) => {
      resultSettled = true;
      return result;
    });
    await resolveOnNextTick();
    expect(resultSettled).to.equal(false);

    resolveFieldValue('ok');

    const result = await promisedResult;
    expectJSON(result).toDeepEqual({
      data: { blocker: null },
      errors: [
        {
          message: 'Aborted!',
          path: ['blocker'],
          locations: [{ line: 3, column: 9 }],
        },
      ],
    });
  });

  it('throws the aborted execution error with a completed initial result in the atypical internal resolver-abort case', async () => {
    const abortController = new AbortController();
    const abortReason = new Error('Custom abort error');
    const document = parse(`
      query {
        aborter
      }
    `);

    const caughtError = await expectPromise(
      Promise.resolve().then(() =>
        execute({
          document,
          schema,
          abortSignal: abortController.signal,
          rootValue: {
            aborter: () => {
              abortController.abort(abortReason);
              return 'done';
            },
          },
        }),
      ),
    ).toRejectWith('Custom abort error');

    assert(caughtError instanceof AbortedGraphQLExecutionError);
    expect(caughtError.cause).to.equal(abortReason);
    expect(isPromise(caughtError.abortedResult)).to.equal(false);
    expectJSON(caughtError.abortedResult).toDeepEqual({
      data: {
        aborter: 'done',
      },
    });
  });

  it('throws the aborted execution error with an external abort while incremental initial result is still pending', async () => {
    await expectEqualPromisesOrValues(
      [experimentalExecuteIncrementally, legacyExecuteIncrementally].map(
        async (executeIncrementally) => {
          const abortController = new AbortController();
          const abortReason = new Error('Custom abort error');

          const { promise: delayedAborter, resolve: resolveAborter } =
            promiseWithResolvers<string>();
          const { promise: fieldStarted, resolve: resolveFieldStarted } =
            // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
            promiseWithResolvers<void>();

          delayedAborter.then(
            () => {
              abortController.abort(abortReason);
            },
            () => {
              abortController.abort(abortReason);
            },
          );

          const executionResult = Promise.resolve().then(() =>
            executeIncrementally({
              schema,
              document: parse(`
                query {
                  todo {
                    id
                    ... @defer {
                      items
                    }
                  }
                  aborter
                }
              `),
              abortSignal: abortController.signal,
              rootValue: {
                aborter() {
                  resolveFieldStarted(undefined);
                  return delayedAborter;
                },
                todo: {
                  id: '1',
                  items: ['a'],
                },
              },
            }),
          );

          await fieldStarted;
          resolveAborter('done');

          const caughtError =
            await expectPromise(executionResult).toRejectWith(
              'Custom abort error',
            );

          assert(caughtError instanceof AbortedGraphQLExecutionError);
          expect(caughtError.cause).to.equal(abortReason);
          expect(isPromise(caughtError.abortedResult)).to.equal(true);

          const abortedResult = await caughtError.abortedResult;
          expect(abortedResult.initialResult).to.be.an('object');
        },
      ),
    );
  });

  it('finishes a discarded stream after the pending initial result of executeSync settles', async () => {
    const initial = promiseWithResolvers<string>();
    const finished = promiseWithResolvers<undefined>();
    expect(() =>
      executeSync({
        schema,
        document: parse('{ todo { items @stream } blocker }'),
        rootValue: { todo: { items: ['item'] }, blocker: initial.promise },
        hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
      }),
    ).to.throw('GraphQL execution failed to complete synchronously.');
    initial.resolve('done');
    await finished.promise;
  });

  it('preserves a caller abort and its partial incremental result in executeSync', async () => {
    const controller = new AbortController();
    const reason = new Error('caller stopped');
    let caught: unknown;
    try {
      executeSync({
        schema,
        document: parse('{ todo { items @stream } aborter }'),
        rootValue: {
          todo: { items: ['item'] },
          aborter() {
            controller.abort(reason);
            return 'done';
          },
        },
        abortSignal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof AbortedGraphQLExecutionError);
    expect(caught.cause).to.equal(reason);
    expectJSON(caught.abortedResult.initialResult).toDeepEqual({
      data: { todo: { items: [] }, aborter: 'done' },
      pending: [{ id: '0', path: ['todo', 'items'] }],
      hasNext: true,
    });
    await caught.abortedResult.subsequentResults.return();
  });

  it('does not wrap aborts after the initial result', async () => {
    const abortController = new AbortController();
    const { promise: deferredItems } =
      promiseWithResolvers<ReadonlyArray<string>>();

    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse(`
        query {
          todo {
            id
            ... @defer {
              items
            }
          }
        }
      `),
      enableEarlyExecution: true,
      abortSignal: abortController.signal,
      rootValue: {
        todo: {
          id: '1',
          items: () => deferredItems,
        },
      },
    });

    assert('initialResult' in result);
    const iterator = result.subsequentResults[Symbol.asyncIterator]();
    abortController.abort();

    const caughtError = await expectPromise(iterator.next()).toRejectWith(
      'This operation was aborted',
    );

    expect(caughtError).not.to.be.an.instanceOf(AbortedGraphQLExecutionError);
  });

  describe('resolver signals after the initial incremental result', () => {
    it('forwards an external abort reason', () =>
      expectResolverAbortReason(experimentalExecuteIncrementally, 'signal'));

    it('forwards the reason thrown by the consumer', () =>
      expectResolverAbortReason(experimentalExecuteIncrementally, 'throw'));

    it('forwards an external abort reason during legacy execution', () =>
      expectResolverAbortReason(legacyExecuteIncrementally, 'signal'));

    it('forwards the reason thrown by the consumer during legacy execution', () =>
      expectResolverAbortReason(legacyExecuteIncrementally, 'throw'));
  });

  it('should stop the execution when aborted during nested object field completion', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          author {
            id
          }
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: {
          id: '1',
          /* node:coverage ignore next 3 */
          author: async () =>
            Promise.resolve(() => expect.fail('Should not be called')),
        },
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop the execution when aborted despite a hanging resolver', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          author {
            id
          }
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: () =>
          new Promise(() => {
            /* will never resolve */
          }),
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop the execution when aborted despite a hanging item', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          items
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: () => ({
          id: '1',
          items: [
            new Promise(() => {
              /* will never resolve */
            }),
          ],
        }),
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop the execution when aborted during promised list item completion', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          items
        }
      }
    `);
    const { promise: itemPromise, resolve: resolveItem } =
      promiseWithResolvers<string>();

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: () => ({
          items: [itemPromise],
        }),
      },
    });

    abortController.abort();
    resolveItem('value');

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop the execution when aborted despite a hanging async item', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          items
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        todo: () => ({
          id: '1',
          async *items() {
            yield await new Promise(() => {
              /* will never resolve */
            }); /* node:coverage disable */
          } /* node:coverage enable */,
        }),
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop resolving abstract types after aborting', async () => {
    const abortController = new AbortController();
    const { promise: resolveTypePromise, resolve: resolveType } =
      promiseWithResolvers<string>();
    const { promise: resolveTypeStarted, resolve: resolveTypeStartedResolve } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();

    const nodeInterface = new GraphQLInterfaceType({
      name: 'Node',
      fields: {
        id: { type: GraphQLString },
      },
      resolveType() {
        resolveTypeStartedResolve();
        return resolveTypePromise;
      },
    });

    const userType = new GraphQLObjectType({
      name: 'User',
      interfaces: [nodeInterface],
      fields: {
        id: { type: GraphQLString },
      },
    });

    const interfaceSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          node: {
            type: nodeInterface,
            resolve: () => ({ id: '1' }),
          },
        },
      }),
      types: [userType],
    });

    const document = parse('{ node { id } }');

    const resultPromise = execute({
      schema: interfaceSchema,
      document,
      abortSignal: abortController.signal,
    });

    await resolveTypeStarted;
    abortController.abort();
    resolveType('User');

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop resolving isTypeOf after aborting', async () => {
    const abortController = new AbortController();
    const { promise: isTypeOfPromise, resolve: resolveIsTypeOf } =
      promiseWithResolvers<boolean>();
    const { promise: isTypeOfStarted, resolve: resolveIsTypeOfStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();

    const todoType = new GraphQLObjectType({
      name: 'Todo',
      fields: {
        id: { type: GraphQLString },
      },
      isTypeOf() {
        resolveIsTypeOfStarted();
        return isTypeOfPromise;
      },
    });

    const isTypeOfSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          todo: {
            type: todoType,
            resolve: () => ({ id: '1' }),
          },
        },
      }),
    });

    const document = parse('{ todo { id } }');

    const resultPromise = execute({
      schema: isTypeOfSchema,
      document,
      abortSignal: abortController.signal,
    });

    await isTypeOfStarted;
    abortController.abort();
    resolveIsTypeOf(true);

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('should stop the execution when aborted with proper null bubbling', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        nonNullableTodo {
          id
          author {
            id
          }
        }
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        nonNullableTodo: async () =>
          Promise.resolve({
            id: '1',
            /* node:coverage ignore next */
            author: () => expect.fail('Should not be called'),
          }),
      },
    });

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  it('suppresses sibling errors after a non-null error bubbles', async () => {
    const { promise: boomPromise, reject: rejectBoom } =
      promiseWithResolvers<string>();
    const { promise: sidePromise, reject: rejectSide } =
      promiseWithResolvers<string>();

    const parentType = new GraphQLObjectType({
      name: 'Parent',
      fields: {
        boom: {
          type: new GraphQLNonNull(GraphQLString),
          resolve: () => boomPromise,
        },
        side: {
          type: GraphQLString,
          resolve: () => sidePromise,
        },
      },
    });

    const bubbleSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          parent: {
            type: parentType,
            resolve: () => ({}),
          },
          other: {
            type: GraphQLString,
            resolve: () => 'ok',
          },
        },
      }),
    });

    const document = parse('{ parent { boom side } other }');
    const resultPromise = execute({ schema: bubbleSchema, document });

    rejectBoom(new Error('boom'));
    // wait for boom to bubble up
    await resolveOnNextTick();
    await resolveOnNextTick();
    await resolveOnNextTick();
    rejectSide(new Error('side'));

    const result = await resultPromise;
    expectJSON(result).toDeepEqual({
      data: {
        parent: null,
        other: 'ok',
      },
      errors: [
        {
          message: 'boom',
          locations: [{ line: 1, column: 12 }],
          path: ['parent', 'boom'],
        },
      ],
    });
  });

  it('closes a late list below a nulled parent while an unrelated field is still pending', async () => {
    const late = promiseWithResolvers<unknown>();
    const blocker = promiseWithResolvers<string>();
    const items = asyncList<string>(() =>
      Promise.resolve({ done: true, value: undefined }),
    );
    const next = spyOnMethod(items, 'next');
    const closed = spyOnMethod(items, 'return');
    const result = execute({
      schema: buildSchema(
        'type Query { branch: Branch blocker: String } type Branch { items: [String] required: String! }',
      ),
      document: parse('{ branch { items required } blocker }'),
      rootValue: { branch: { items: late.promise }, blocker: blocker.promise },
    });

    late.resolve(items);
    await setImmediate();
    blocker.resolve('ok');
    expectJSON(await result).toDeepEqual({
      data: { branch: null, blocker: 'ok' },
      errors: [
        {
          message: 'Cannot return null for non-nullable field Branch.required.',
          locations: [{ line: 1, column: 18 }],
          path: ['branch', 'required'],
        },
      ],
    });
    expect(next.callCount).to.equal(0);
    expect(closed.callCount).to.equal(1);
  });

  it('skips late object completion when its parent is nulled during type resolution', async () => {
    const schemaWithChoice = buildSchema(`
      type Query { branch: Branch blocker: String }
      type Branch { choice: Choice object: Item required: String! }
      union Choice = Item
      type Item { value: String }
    `);
    const itemType = schemaWithChoice.getType('Item');
    assert(itemType instanceof GraphQLObjectType);
    const typeName = promiseWithResolvers<string>();
    const matches = promiseWithResolvers<boolean>();
    const blocker = promiseWithResolvers<string>();
    const calls: Array<string> = [];
    const item = { value: () => calls.push('value') };
    itemType.isTypeOf = () => {
      calls.push('isTypeOf');
      return matches.promise;
    };
    const result = execute({
      schema: schemaWithChoice,
      document: parse(
        '{ branch { choice { __typename } object { value } required } blocker }',
      ),
      typeResolver: () => typeName.promise,
      rootValue: {
        branch: { choice: item, object: item },
        blocker: blocker.promise,
      },
    });

    typeName.resolve('Item');
    matches.resolve(true);
    await setImmediate();
    blocker.resolve('ok');
    expectJSON(await result).toDeepEqual({
      data: { branch: null, blocker: 'ok' },
      errors: [
        {
          message: 'Cannot return null for non-nullable field Branch.required.',
          locations: [{ line: 1, column: 51 }],
          path: ['branch', 'required'],
        },
      ],
    });
    expect(calls).to.deep.equal(['isTypeOf']);
  });

  describe('null propagation before the initial response', () => {
    it('closes eager streams as their rows are nulled', () =>
      expectNulledRowsClosed('items @stream'));

    it('closes eager deferred lists as their rows are nulled', () =>
      expectNulledRowsClosed('... @defer { items }'));
  });

  it('closes active lists below nulled parents and leaves sibling lists open', async () => {
    const pending = promiseWithResolvers<IteratorResult<string>>();
    const closed: Array<number | 'keep'> = [];
    const indices = [0, 1];
    const result = execute({
      schema: buildSchema(
        'type Query { keep: [String] branches: [Branch] } type Branch { items: [String] required: String! }',
      ),
      document: parse('{ keep branches { items required } }'),
      rootValue: {
        keep: list('keep'),
        branches: indices.map((index) => ({ items: list(index) })),
      },
    });

    expect(closed).to.deep.equal(indices);
    pending.resolve({ done: true, value: undefined });
    expectJSON(await result).toDeepEqual({
      data: { keep: [], branches: indices.map(() => null) },
      errors: indices.map((index) => ({
        message: 'Cannot return null for non-nullable field Branch.required.',
        locations: [{ line: 1, column: 25 }],
        path: ['branches', index, 'required'],
      })),
    });

    function list(name: number | 'keep') {
      return asyncList(
        () => pending.promise,
        () => {
          closed.push(name);
        },
      );
    }
  });

  it('should stop late sibling object completion after non-null bubbling returns a response', async () => {
    const { promise: boomPromise, reject: rejectBoom } =
      promiseWithResolvers<string>();
    const { promise: sidePromise, resolve: resolveSide } =
      promiseWithResolvers<{
        value: () => string;
      }>();
    const sideType = new GraphQLObjectType({
      name: 'LateSide',
      fields: {
        value: { type: GraphQLString },
      },
    });

    const parentType = new GraphQLObjectType({
      name: 'LateParent',
      fields: {
        boom: {
          type: new GraphQLNonNull(GraphQLString),
          resolve: () => boomPromise,
        },
        side: {
          type: sideType,
          resolve: () => sidePromise,
        },
      },
    });

    const bubbleSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'LateQuery',
        fields: {
          parent: {
            type: parentType,
            resolve: () => ({}),
          },
          other: {
            type: GraphQLString,
            resolve: () => 'ok',
          },
        },
      }),
    });

    const document = parse('{ parent { boom side { value } } other }');
    const resultPromise = execute({ schema: bubbleSchema, document });

    rejectBoom(new Error('boom'));
    // wait for boom to bubble up
    await resolveOnNextTick();
    await resolveOnNextTick();
    await resolveOnNextTick();
    const result = await resultPromise;
    const lateSide = {
      value: () => 'late value',
    };
    const lateValueSpy = spyOnMethod(lateSide, 'value');
    resolveSide(lateSide);
    await resolveOnNextTick();
    await resolveOnNextTick();
    expect(lateValueSpy.callCount).to.equal(0);

    expectJSON(result).toDeepEqual({
      data: {
        parent: null,
        other: 'ok',
      },
      errors: [
        {
          message: 'boom',
          locations: [{ line: 1, column: 12 }],
          path: ['parent', 'boom'],
        },
      ],
    });
  });

  it('should stop the execution when aborted mid-mutation', async () => {
    const abortController = new AbortController();
    const document = parse(`
      mutation {
        foo
        bar
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        foo: async () => Promise.resolve('baz'),
        /* node:coverage ignore next */
        bar: () => expect.fail('Should not be called'),
      },
    });

    await resolveOnNextTick();
    await resolveOnNextTick();
    await resolveOnNextTick();

    abortController.abort();

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
  });

  describe('completed mutation fields on the abort error', () => {
    it('preserves a synchronous field', async () => {
      const reason = new Error('cancelled');
      const error = expectToThrow(() =>
        executeAbortingMutation('saved', reason),
      );
      await expectCompletedMutationFields(error, reason);
    });

    it('preserves an asynchronous field', async () => {
      const reason = new Error('cancelled');
      const error = await expectPromise(
        executeAbortingMutation(Promise.resolve('saved'), reason),
      ).toRejectWith(reason.message);
      await expectCompletedMutationFields(error, reason);
    });
  });

  it('should stop the execution when aborted pre-execute', () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          id
          author {
            id
          }
        }
      }
    `);
    abortController.abort();

    expect(() =>
      execute({
        document,
        schema,
        abortSignal: abortController.signal,
        rootValue: {
          /* node:coverage ignore next */
          todo: () => expect.fail('Should not be called'),
        },
      }),
    ).to.throw('This operation was aborted');
  });

  it('should stop the execution when aborted before cancellation is wired', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        blocker
      }
    `);

    const resultPromise = execute({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        blocker: () => {
          abortController.abort(new Error('Custom abort error'));
          return new Promise(() => {
            /* will never resolve */
          });
        },
      },
    });

    await expectPromise(resultPromise).toRejectWith('Custom abort error');
  });

  it('exposes the external abort signal to the subscription source resolver', async () => {
    const controller = new AbortController();
    const result = subscribeToFoo(
      (_args: unknown, _context: unknown, info: GraphQLResolveInfo) => {
        expect(info.getAbortSignal()).to.equal(controller.signal);
        return asyncList(() =>
          Promise.resolve({ done: true, value: undefined }),
        );
      },
      controller.signal,
    );
    assert(isAsyncIterable(result));
    expect(await result[Symbol.asyncIterator]().next()).to.deep.equal({
      value: undefined,
      done: true,
    });
  });

  it('skips the subscription source resolver when setup starts after abort', () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled before setup'));
    const result = subscribe({
      schema,
      document: parse('subscription { foo }'),
      abortSignal: controller.signal,
      rootValue: {
        foo() {
          throw new Error('unexpected resolver call');
        },
      },
    });
    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'cancelled before setup',
          locations: [{ line: 1, column: 16 }],
          path: ['foo'],
        },
      ],
    });
  });

  it('should stop the execution when aborted prior to return of a subscription resolver', async () => {
    const abortController = new AbortController();
    const document = parse(`
      subscription {
        foo
      }
    `);

    const subscriptionPromise = subscribe({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        foo: async () =>
          new Promise(() => {
            /* will never resolve */
          }),
      },
    });

    abortController.abort();

    const result = await subscriptionPromise;

    expectJSON(result).toDeepEqual({
      errors: [
        {
          message: 'This operation was aborted',
          path: ['foo'],
          locations: [{ line: 3, column: 9 }],
        },
      ],
    });
  });

  it('closes a subscription source delivered after subscription setup was aborted', async () => {
    const controller = new AbortController();
    const source = promiseWithResolvers<unknown>();
    const closed = promiseWithResolvers<undefined>();
    const iterator = {
      next() {
        throw new Error('unexpected next');
      },
      return() {
        closed.resolve(undefined);
        return Promise.reject(new Error('return failed'));
      },
    };
    const result = subscribeToFoo(() => source.promise, controller.signal);
    controller.abort();
    expectJSON(await result).toDeepEqual({
      errors: [
        {
          message: 'This operation was aborted',
          locations: [{ line: 1, column: 16 }],
          path: ['foo'],
        },
      ],
    });
    source.resolve({ [Symbol.asyncIterator]: () => iterator });
    await closed.promise;
  });

  it('observes an event delivered by a pending subscription pull after cancellation', async () => {
    const controller = new AbortController();
    const pending = promiseWithResolvers<IteratorResult<unknown>>();
    const late = promiseWithResolvers<unknown>();
    const cursor = {
      next() {
        return pending.promise;
      },
      return() {
        return Promise.resolve({ done: true, value: undefined });
      },
    };
    const source = {
      [Symbol.asyncIterator]() {
        return { ...cursor };
      },
    };
    const next = spyOnMethod(cursor, 'next');
    const returned = spyOnMethod(cursor, 'return');
    const acquired = spyOnMethod(source, Symbol.asyncIterator);
    const subscription = subscribeToFoo(source, controller.signal);
    assert(isAsyncIterable(subscription));
    const first = subscription.next();
    controller.abort();
    await expectPromise(first).toRejectWith('This operation was aborted');
    await expectPromise(subscription.next()).toRejectWith(
      'This operation was aborted',
    );
    expect(acquired.callCount).to.equal(1);
    expect(returned.callCount).to.equal(1);
    expect(next.callCount).to.equal(1);
    const observed = spyOnMethod(late.promise, 'then');
    pending.resolve({ done: false, value: late.promise });
    await resolveOnNextTick();
    expect(observed.callCount).to.equal(1);
    late.resolve('event');
  });

  it('skips formatting a discarded subscription resolver result', async () => {
    const controller = new AbortController();
    const source = promiseWithResolvers<unknown>();
    const result = subscribeToFoo(() => source.promise, controller.signal);
    const value = { toJSON: () => 'unused' };
    const toJSON = spyOnMethod(value, 'toJSON');

    controller.abort();
    await result;
    source.resolve(value);
    await resolveOnNextTick();
    expect(toJSON.callCount).to.equal(0);
  });

  it('handles a subscription source that rejects after the setup was cancelled', async () => {
    const controller = new AbortController();
    const source = promiseWithResolvers<unknown>();
    const result = subscribeToFoo(() => source.promise, controller.signal);
    controller.abort();
    expectJSON(await result).toDeepEqual({
      errors: [
        {
          message: 'This operation was aborted',
          locations: [{ line: 1, column: 16 }],
          path: ['foo'],
        },
      ],
    });
    source.reject(new Error('late source failure'));
    await resolveOnNextTick();
  });

  it('closes an already-aborted subscription source without pulling it', async () => {
    const controller = new AbortController();
    const iterator = asyncList(() => {
      throw new Error('unexpected next');
    });
    const returned = spyOnMethod(iterator, 'return');
    const next = spyOnMethod(iterator, 'next');
    const subscription = subscribeToFoo(() => {
      controller.abort();
      return iterator;
    }, controller.signal);
    assert(isAsyncIterable(subscription));
    await expectPromise(subscription.next()).toRejectWith(
      'This operation was aborted',
    );
    expect(returned.callCount).to.equal(1);
    expect(next.callCount).to.equal(0);
  });

  it('should successfully wrap the subscription', async () => {
    const abortController = new AbortController();
    const document = parse(`
      subscription {
        foo
      }
    `);

    async function* foo() {
      yield await Promise.resolve({ foo: 'foo' });
    }

    const subscription = await subscribe({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        foo: Promise.resolve(foo()),
      },
    });

    assert(isAsyncIterable(subscription));

    expectJSON(await subscription.next()).toDeepEqual({
      value: {
        data: {
          foo: 'foo',
        },
      },
      done: false,
    });

    expectJSON(await subscription.next()).toDeepEqual({
      value: undefined,
      done: true,
    });
  });

  it('should stop the execution when aborted during subscription', async () => {
    const abortController = new AbortController();
    const document = parse(`
      subscription {
        foo
      }
    `);

    async function* foo() {
      yield await Promise.resolve({ foo: 'foo' });
    }

    const subscription = subscribe({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        foo: foo(),
      },
    });

    assert(isAsyncIterable(subscription));

    expectJSON(await subscription.next()).toDeepEqual({
      value: {
        data: {
          foo: 'foo',
        },
      },
      done: false,
    });

    abortController.abort();

    await expectPromise(subscription.next()).toRejectWith(
      'This operation was aborted',
    );
  });

  it('keeps a completed subscription closed when its signal aborts later', async () => {
    const controller = new AbortController();
    const source = asyncList(() =>
      Promise.resolve({ done: true, value: undefined }),
    );
    const subscription = subscribeToFoo(source, controller.signal);
    assert(isAsyncIterable(subscription));
    const done = { done: true, value: undefined };
    expect(await subscription.next()).to.deep.equal(done);

    controller.abort();
    expect(await subscription.next()).to.deep.equal(done);
  });

  it('should stop the execution when aborted during subscription returned asynchronously', async () => {
    const abortController = new AbortController();
    const document = parse(`
      subscription {
        foo
      }
    `);

    async function* foo() {
      yield await Promise.resolve({ foo: 'foo' });
    }

    const subscription = await subscribe({
      document,
      schema,
      abortSignal: abortController.signal,
      rootValue: {
        foo: Promise.resolve(foo()),
      },
    });

    assert(isAsyncIterable(subscription));

    expectJSON(await subscription.next()).toDeepEqual({
      value: {
        data: {
          foo: 'foo',
        },
      },
      done: false,
    });

    abortController.abort();

    await expectPromise(subscription.next()).toRejectWith(
      'This operation was aborted',
    );
  });

  it('waits for an outstanding list pull after cancellation', async () => {
    const controller = new AbortController();
    const pending = promiseWithResolvers<IteratorResult<string>>();
    const finished = promiseWithResolvers<undefined>();
    const onFinished = spyOnMethod(finished, 'resolve');
    const result = execute({
      schema,
      document: parse('{ todo { items } }'),
      rootValue: { todo: { items: asyncList(() => pending.promise) } },
      abortSignal: controller.signal,
      hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
    });
    controller.abort();
    await expectPromise(result).toRejectWith('This operation was aborted');
    await setImmediate();
    expect(onFinished.callCount).to.equal(0);
    pending.resolve({ done: true, value: undefined });
    await finished.promise;
  });

  it('closes a pending async list and observes its late item after a sibling fails', () =>
    expectPendingListCleanup('sibling failure'));

  it('closes a pending async list and observes its late item after an external abort', () =>
    expectPendingListCleanup('external abort'));

  it('closes a discarded list when its deferred group ends', async () => {
    const pending = promiseWithResolvers<IteratorResult<string>>();
    const other = promiseWithResolvers<string>();
    const list = asyncList(() => pending.promise);
    const returned = spyOnMethod(list, 'return');
    const result = await experimentalExecuteIncrementally({
      schema: buildSchema(
        'type Query { items: [String] required: String! other: String }',
      ),
      document: parse('{ ... @defer { items required } ... @defer { other } }'),
      rootValue: { items: list, required: null, other: other.promise },
    });
    assert('subsequentResults' in result);
    try {
      await result.subsequentResults.next();
      expect(returned.callCount).to.equal(1);
    } finally {
      pending.resolve({ done: true, value: undefined });
      other.resolve('ok');
      await result.subsequentResults.return();
    }
  });

  it('closes a discarded async list when the remaining execution finishes', async () => {
    const ended = promiseWithResolvers<IteratorResult<string>>();
    const dropped = promiseWithResolvers<IteratorResult<string>>();
    const failed = promiseWithResolvers<string>();
    const unused = asyncList(() => dropped.promise);
    const closed = spyOnMethod(unused, 'return');
    const other = asyncList(() => ended.promise);
    const otherReturn = spyOnMethod(other, 'return');
    const result = execute({
      schema: buildSchema(
        'type Query { parent: Parent other: [String] } type Parent { items: [String] required: String! }',
      ),
      document: parse('{ parent { items required } other }'),
      rootValue: {
        parent: {
          items: unused,
          required: failed.promise,
        },
        other,
      },
    });
    failed.reject(new Error('required'));
    await resolveOnNextTick();
    expect(closed.callCount).to.equal(0);
    ended.resolve({ done: true, value: undefined });
    expectJSON(await result).toDeepEqual({
      data: { parent: null, other: [] },
      errors: [
        {
          message: 'required',
          locations: [{ line: 1, column: 18 }],
          path: ['parent', 'required'],
        },
      ],
    });
    expect(closed.callCount).to.equal(1);
    expect(otherReturn.callCount).to.equal(0);
    dropped.reject(new Error('late next'));
  });

  it('closes an async list returned synchronously by a resolver that aborts', async () => {
    const controller = new AbortController();
    const iterator = asyncList(() => {
      throw new Error('unexpected next');
    });
    const returned = spyOnMethod(iterator, 'return');
    const result = execute({
      schema,
      document: parse('{ todo { items } }'),
      abortSignal: controller.signal,
      rootValue: {
        todo: {
          items() {
            controller.abort();
            return iterator;
          },
        },
      },
    });
    await expectPromise(result).toRejectWith('This operation was aborted');
    expect(returned.callCount).to.equal(1);
  });

  it('skips child fields when a pending list pull cancels execution', async () => {
    const controller = new AbortController();
    const todo = { id: () => '1' };
    const id = spyOnMethod(todo, 'id');
    const result = execute({
      schema: buildSchema('type Query { todos: [Todo] } type Todo { id: ID }'),
      document: parse('{ todos { id } }'),
      abortSignal: controller.signal,
      rootValue: {
        todos: asyncList(() => {
          controller.abort();
          return Promise.resolve({ done: false, value: todo });
        }),
      },
    });
    await expectPromise(result).toRejectWith('This operation was aborted');
    expect(id.callCount).to.equal(0);
  });

  it('observes the value yielded by a sync producer that aborts before exhaustion', async () => {
    const controller = new AbortController();
    const item = promiseWithResolvers<string>();
    const iterator = produce();
    const returned = spyOnMethod(iterator, 'return');
    expect(() =>
      execute({
        schema,
        document: parse('{ todo { items } }'),
        abortSignal: controller.signal,
        rootValue: { todo: { items: iterator } },
      }),
    ).to.throw('This operation was aborted');
    expect(returned.callCount).to.equal(0);
    item.reject(new Error('late'));
    await setImmediate();

    function* produce() {
      controller.abort();
      yield item.promise;
    }
  });

  it('retains the completed list when its final pull aborts execution', () => {
    const controller = new AbortController();
    const items = abortOnFinalPull(controller);
    const returned = spyOnMethod(items, 'return');
    let caught: unknown;
    try {
      execute({
        schema,
        document: parse('{ todo { items } }'),
        rootValue: { todo: { items } },
        abortSignal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof AbortedGraphQLExecutionError);
    expectJSON(caught.abortedResult).toDeepEqual({
      data: { todo: { items: ['item'] } },
    });
    expect(returned.callCount).to.equal(0);
  });

  describe('when a sync stream aborts on its final pull', () => {
    it('does not close the stream during incremental execution', () =>
      expectNoReturnAfterFinalStreamPull(experimentalExecuteIncrementally));

    it('does not close the stream during legacy incremental execution', () =>
      expectNoReturnAfterFinalStreamPull(legacyExecuteIncrementally));
  });

  describe('tracking lists after null propagation', () => {
    it('tracks a list returned by a late field', () =>
      expectLateListTracked('field'));

    it('tracks a list returned by a late list item', () =>
      expectLateListTracked('list item'));
  });

  it('ignores async iterator return errors after aborting list completion', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          items
        }
      }
    `);
    const { promise: nextReturned, resolve: resolveNextReturned } =
      promiseWithResolvers<IteratorResult<string>>();
    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        resolveNextStarted();
        return nextReturned;
      },
      return() {
        throw new Error('Return failed');
      },
    };
    const returnSpy = spyOnMethod(asyncIterator, 'return');

    const resultPromise = execute({
      schema,
      document,
      rootValue: {
        todo: {
          items: asyncIterator,
        },
      },
      abortSignal: abortController.signal,
    });
    await nextStarted;
    abortController.abort();
    resolveNextReturned({ value: 'value', done: false });

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
    expect(returnSpy.callCount).to.equal(1);
  });

  it('ignores async iterator return promise rejections after aborting list completion', async () => {
    const abortController = new AbortController();
    const document = parse(`
      query {
        todo {
          items
        }
      }
    `);
    const { promise: nextReturned, resolve: resolveNextReturned } =
      promiseWithResolvers<IteratorResult<string>>();
    const { promise: nextStarted, resolve: resolveNextStarted } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const asyncIterator = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        resolveNextStarted();
        return nextReturned;
      },
      return() {
        return Promise.reject(new Error('Return failed'));
      },
    };
    const returnSpy = spyOnMethod(asyncIterator, 'return');

    const resultPromise = execute({
      schema,
      document,
      rootValue: {
        todo: {
          items: asyncIterator,
        },
      },
      abortSignal: abortController.signal,
    });
    await nextStarted;
    abortController.abort();
    resolveNextReturned({ value: 'value', done: false });

    await expectPromise(resultPromise).toRejectWith(
      'This operation was aborted',
    );
    expect(returnSpy.callCount).to.equal(1);
  });
});
