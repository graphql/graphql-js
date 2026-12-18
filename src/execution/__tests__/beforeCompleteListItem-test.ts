import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveOnNextTick } from '../../__testUtils__/resolveOnNextTick.ts';
import { spyOn } from '../../__testUtils__/spyOn.ts';

import { pathToArray } from '../../jsutils/Path.ts';
import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';

import { parse } from '../../language/parser.ts';

import type { GraphQLResolveInfo } from '../../type/definition.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { AbortedGraphQLExecutionError } from '../AbortedGraphQLExecutionError.ts';
import { executeSync, experimentalExecuteIncrementally } from '../execute.ts';

const schema = buildSchema(`
  type Query { teams: [Team], rows: [[Int]], numbers: [Int] }
  type Team { members: [Int] }
`);

describe('beforeCompleteListItem', () => {
  it('counts null and promised items at each dimension of a list', async () => {
    const seen: Array<ReadonlyArray<string | number>> = [];
    let rowsInfo: GraphQLResolveInfo | undefined;
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ matrix: rows @stream(if: false) }'),
      fieldResolver(_source, _args, _context, info) {
        rowsInfo = info;
        return [null, [], Promise.resolve([Promise.resolve(1), null])];
      },
      hooks: {
        beforeCompleteListItem(path, info) {
          assert.equal(info, rowsInfo);
          assert.equal(info.fieldName, 'rows');
          assert.deepEqual(pathToArray(info.path), ['matrix']);
          seen.push(pathToArray(path));
        },
      },
    });
    assert.ok('data' in result);
    assert.deepEqual(result.data?.matrix, [null, [], [1, null]]);
    assert.deepEqual(seen, [
      ['matrix', 0],
      ['matrix', 1],
      ['matrix', 2],
      ['matrix', 2, 0],
      ['matrix', 2, 1],
    ]);
  });

  for (const asyncSource of [false, true]) {
    it(`passes the owning field's path for initial and streamed ${asyncSource ? 'asynchronous' : 'synchronous'} rows`, async () => {
      const seen = new Map<string, string>();
      const teams = [{ members: [1, 2] }, { members: [3, 4] }];
      const result = await experimentalExecuteIncrementally({
        schema,
        document: parse(
          '{ t: teams @stream(initialCount: 1) { m: members @stream(initialCount: 1) } }',
        ),
        rootValue: {
          teams: asyncSource
            ? async function* teamRows() {
                yield* await Promise.resolve(teams);
              }
            : teams,
        },
        hooks: {
          beforeCompleteListItem(path, info) {
            const key = pathToArray(path).join('.');
            assert.equal(seen.has(key), false);
            seen.set(key, pathToArray(info.path).join('.'));
          },
        },
      });
      assert.ok('initialResult' in result);
      assert.deepEqual(result.initialResult.data?.t, [
        Object.assign(Object.create(null), { m: [1] }),
      ]);
      for await (const payload of result.subsequentResults) {
        for (const entry of payload.completed ?? []) {
          assert.equal(entry.errors, undefined);
        }
      }
      assert.deepEqual(Object.fromEntries(seen), {
        't.0': 't',
        't.0.m.0': 't.0.m',
        't.0.m.1': 't.0.m',
        't.1': 't',
        't.1.m.0': 't.1.m',
        't.1.m.1': 't.1.m',
      });
    });
  }

  it('observes buffered rows only when completion starts', async () => {
    const seen: Array<string> = [];
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ rows @stream }'),
      rootValue: { rows: [[1], Promise.resolve([2, 3])] },
      hooks: {
        beforeCompleteListItem(path, info) {
          assert.deepEqual(pathToArray(info.path), ['rows']);
          seen.push(pathToArray(path).join('.'));
        },
      },
    });
    assert.ok('initialResult' in result);
    assert.equal(seen.length, 0);
    for await (const payload of result.subsequentResults) {
      for (const entry of payload.completed ?? []) {
        assert.equal(entry.errors, undefined);
      }
    }
    assert.deepEqual(
      seen.sort((a, b) => a.localeCompare(b)),
      ['rows.0', 'rows.0.0', 'rows.1', 'rows.1.0', 'rows.1.1'],
    );
  });

  it('drains a synchronous iterator without completing more items after abort', () => {
    const controller = new AbortController();
    const reason = new Error('Too many list items');
    let count = 0;
    const seen: Array<string | number> = [];
    function* rows() {
      try {
        for (const value of [1, 2, 3]) {
          seen.push(value);
          yield [value];
        }
      } finally {
        seen.push('closed');
      }
    }
    assert.throws(
      () =>
        executeSync({
          schema,
          document: parse('{ rows }'),
          rootValue: { rows },
          abortSignal: controller.signal,
          hooks: {
            beforeCompleteListItem() {
              if (++count > 1) {
                controller.abort(reason);
              }
            },
          },
        }),
      (error) =>
        error instanceof AbortedGraphQLExecutionError && error.cause === reason,
    );
    assert.equal(count, 2);
    assert.deepEqual(seen, [1, 2, 3, 'closed']);
  });

  it('skips buffered items discarded before completion', async () => {
    const seen: Array<string | number> = [];
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ numbers @stream(initialCount: 1) }'),
      rootValue: { numbers: [1, 2, 3] },
      hooks: {
        beforeCompleteListItem(path) {
          seen.push(path.key);
        },
      },
    });
    assert.ok('initialResult' in result);
    await result.subsequentResults.return();
    assert.deepEqual(seen, [0]);
  });

  it('aborts subsequent payloads at a shared cap and closes the async source', async () => {
    const controller = new AbortController();
    const reason = new Error('List item limit');
    let count = 0;
    let closed = false;
    async function* numbers() {
      try {
        yield* await Promise.resolve([0, 1, 2, 3]);
      } finally {
        closed = true;
      }
    }
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ numbers @stream(initialCount: 1) }'),
      abortSignal: controller.signal,
      rootValue: { numbers },
      hooks: {
        beforeCompleteListItem() {
          if (++count > 2) {
            controller.abort(reason);
          }
        },
      },
    });
    assert.ok('initialResult' in result);
    assert.equal(count, 1);
    await assert.rejects(
      async () => {
        for await (const payload of result.subsequentResults) {
          assert.equal(payload.hasNext, true);
        }
      },
      (error) => error === reason,
    );
    assert.equal(count, 3);
    assert.equal(closed, true);
  });

  it('observes promises in discarded synchronous iterables on abort', async () => {
    const controller = new AbortController();
    const finished = promiseWithResolvers<undefined>();
    let pulls = 0;
    function* lazyRow() {
      pulls++;
      yield rejected();
    }
    const rejected = () => Promise.reject(new Error('discarded'));
    assert.throws(
      () =>
        executeSync({
          schema,
          document: parse('{ rows }'),
          abortSignal: controller.signal,
          rootValue: {
            rows: [
              Promise.resolve(lazyRow()),
              new Set([rejected()]),
              new Map([[1, 2]]),
              [rejected()],
            ],
          },
          hooks: {
            beforeCompleteListItem() {
              controller.abort();
            },
            asyncWorkFinished() {
              finished.resolve(undefined);
            },
          },
        }),
      AbortedGraphQLExecutionError,
    );
    await finished.promise;
    assert.equal(pulls, 1);
  });

  it('tracks the discarded item if reading the hook throws', async () => {
    const item = promiseWithResolvers<number>();
    const finished = promiseWithResolvers<undefined>();
    const onFinished = spyOn(() => finished.resolve(undefined));
    let reads = 0;
    const result = executeSync({
      schema,
      document: parse('{ numbers }'),
      rootValue: { numbers: [item.promise, 2] },
      hooks: {
        get beforeCompleteListItem() {
          if (++reads === 1) {
            throw new Error('hook lookup failed');
          }
          return () => undefined;
        },
        asyncWorkFinished: onFinished,
      },
    });

    assert.deepEqual(result.data?.numbers, [null, 2]);
    assert.equal(result.errors?.[0].message, 'hook lookup failed');
    assert.deepEqual(result.errors?.[0].path, ['numbers', 0]);

    await resolveOnNextTick();
    assert.equal(onFinished.callCount, 0);
    item.reject(new Error('discarded'));
    await finished.promise;
    assert.equal(onFinished.callCount, 1);
  });

  it('reports a synchronous hook error at the item path and observes discarded promises', () => {
    const discarded = () => Promise.reject(new Error('discarded'));
    const result = executeSync({
      schema,
      document: parse('{ rows numbers }'),
      rootValue: {
        rows: new Map([
          [1, discarded()],
          [2, discarded()],
        ]),
        numbers: new Set([discarded(), discarded()]),
      },
      hooks: {
        beforeCompleteListItem() {
          throw new Error('hook failed');
        },
      },
    });
    assert.deepEqual(
      result.errors?.map((error) => error.path),
      [
        ['rows', 0],
        ['rows', 1],
        ['numbers', 0],
        ['numbers', 1],
      ],
    );
  });

  it('passes resolver info for a deferred field in a streamed row', async () => {
    const seen: Array<string> = [];
    const result = await experimentalExecuteIncrementally({
      schema,
      document: parse('{ teams @stream { ... @defer { members } } }'),
      rootValue: { teams: [{ members: [1] }] },
      hooks: {
        beforeCompleteListItem(path, info) {
          seen.push(
            pathToArray(path).join('.') +
              ':' +
              pathToArray(info.path).join('.'),
          );
        },
      },
    });
    assert.ok('initialResult' in result);
    for await (const payload of result.subsequentResults) {
      for (const entry of payload.completed ?? []) {
        assert.equal(entry.errors, undefined);
      }
    }
    assert.deepEqual(seen, [
      'teams.0:teams',
      'teams.0.members.0:teams.0.members',
    ]);
  });

  it('reports a promise returned by the hook at the item path', () => {
    const result = executeSync({
      schema,
      document: parse('{ numbers }'),
      rootValue: { numbers: [1] },
      hooks: {
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        beforeCompleteListItem() {
          return Promise.reject(new Error('late'));
        },
      },
    });
    assert.deepEqual(result.data?.numbers, [null]);
    assert.deepEqual(result.errors?.[0].path, ['numbers', 0]);
    assert.match(
      result.errors?.[0].message ?? '',
      /must complete synchronously/,
    );
  });

  it('tracks a promise returned by the hook until it settles', async () => {
    const pending = promiseWithResolvers<undefined>();
    const finished = promiseWithResolvers<undefined>();
    const onFinished = spyOn(() => finished.resolve(undefined));
    const result = executeSync({
      schema,
      document: parse('{ numbers }'),
      rootValue: { numbers: [1] },
      hooks: {
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        beforeCompleteListItem() {
          return pending.promise;
        },
        asyncWorkFinished: onFinished,
      },
    });

    assert.deepEqual(result.data?.numbers, [null]);
    await resolveOnNextTick();
    assert.equal(onFinished.callCount, 0);
    pending.reject(new Error('late'));
    await finished.promise;
    assert.equal(onFinished.callCount, 1);
  });
});
