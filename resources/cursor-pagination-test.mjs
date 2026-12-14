import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';

import * as GraphQL from '../src/index.ts';

const doc = readFileSync(
  new URL('../website/pages/docs/cursor-based-pagination.mdx', import.meta.url),
  'utf8',
);
const blocks = [...doc.matchAll(/^```js\s*\n([\s\S]*?)^```$/gm)].map(
  ([, source]) => source,
);

function snippet(needle) {
  const matches = blocks.filter((source) => source.includes(needle));
  assert.equal(matches.length, 1, `Expected one guide snippet for ${needle}`);
  return matches[0].replace(/^import [^\n]*;\s*$/gm, '');
}

function makeExamples(rows) {
  let queries = 0;
  const db = {
    query(sql, [limit, offset]) {
      assert.equal(
        sql,
        'SELECT id, name FROM users ORDER BY id ASC LIMIT $1 OFFSET $2',
      );
      queries++;
      return Promise.resolve({ rows: rows.slice(offset, offset + limit) });
    },
  };
  // Run the checked-in guide snippets, not a second implementation.
  const setup = compileFunction(
    `
const { GraphQLError, GraphQLObjectType, GraphQLNonNull, GraphQLList,
  GraphQLInt, GraphQLBoolean, GraphQLString } = GraphQL;
const UserType = new GraphQLObjectType({
  name: 'User',
  fields: { id: { type: GraphQLString }, name: { type: GraphQLString } },
});
${snippet('const PageInfoType =')}
${snippet('const UserEdgeType =')}
${snippet('const UserConnectionType =')}
${snippet('const connectionArgs =')}
${snippet('const usersField =')}
${snippet('async function resolveUsers(')}
users.splice(0, users.length, ...fixture);
return { usersField, resolveUsers };`,
    ['GraphQL', 'db', 'fixture'],
  );
  const { usersField, resolveUsers } = setup(GraphQL, db, rows);
  const schema = new GraphQL.GraphQLSchema({
    query: new GraphQL.GraphQLObjectType({
      name: 'Query',
      fields: {
        memory: usersField,
        sql: { ...usersField, resolve: resolveUsers },
      },
    }),
  });
  const query = `
    query ($size: Int, $after: String) {
      memory(first: $size, after: $after) { ...Page }
      sql(first: $size, after: $after) { ...Page }
    }
    fragment Page on UserConnection {
      edges { node { id } cursor }
      pageInfo { startCursor endCursor hasNextPage }
    }`;
  return {
    run: (variableValues) =>
      GraphQL.graphql({ schema, source: query, variableValues }),
    queries: () => queries,
  };
}

const cursor = (index) => Buffer.from(`cursor:${index}`).toString('base64');
const fixture = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i + 1),
    name: `User ${i + 1}`,
  }));

async function checkPage(examples, vars, ids, start, more) {
  const result = await examples.run(vars);
  assert.equal(result.errors, undefined);
  const { memory, sql } = result.data;
  assert.deepEqual(memory, sql);
  assert.deepEqual(
    memory.edges.map(({ node }) => node.id),
    ids,
  );
  assert.deepEqual(
    memory.edges.map(({ cursor: value }) => value),
    ids.map((_, i) => cursor(start + i)),
  );
  assert.equal(memory.pageInfo.startCursor, ids.length ? cursor(start) : null);
  assert.equal(
    memory.pageInfo.endCursor,
    ids.length ? cursor(start + ids.length - 1) : null,
  );
  assert.equal(memory.pageInfo.hasNextPage, more);
  return memory.pageInfo.endCursor;
}

const sizes = [undefined, null, 0, 1, 2, 3, 9, 10, 11, 30];
const lengths = [0, 1, 4, 12];
const afters = [-1, 0, 2, 3, 9, 11, 15];
for (const length of lengths) {
  const rows = fixture(length);
  const examples = makeExamples(rows);
  for (const size of sizes) {
    for (const after of afters) {
      test(`length=${length} size=${size} after=${after}`, async () => {
        const start = after + 1;
        const limit = size ?? 10;
        const count = Math.max(0, Math.min(limit, length - start));
        const ids = Array.from({ length: count }, (_, i) =>
          String(start + i + 1),
        );
        const vars = {};
        if (size !== undefined) {
          vars.size = size;
        }
        if (after >= 0) {
          vars.after = cursor(after);
        }
        await checkPage(examples, vars, ids, start, start + count < length);
      });
    }
  }
}

test('negative page size errors in both resolvers without a SQL query', async () => {
  const examples = makeExamples(fixture(4));
  const { errors, data } = await examples.run({ size: -1 });
  assert.deepEqual(
    errors.map(({ path }) => path),
    [['memory'], ['sql']],
  );
  assert(
    errors.every(({ message }) => message === '`first` must be non-negative.'),
  );
  assert.equal(data.memory, null);
  assert.equal(data.sql, null);
  assert.equal(examples.queries(), 0);
});

test('walk all pages and verify the final cursor is exhausted', async () => {
  const examples = makeExamples(fixture(7));
  const first = await checkPage(
    examples,
    { size: 3 },
    ['1', '2', '3'],
    0,
    true,
  );
  const second = await checkPage(
    examples,
    { size: 3, after: first },
    ['4', '5', '6'],
    3,
    true,
  );
  const after = await checkPage(
    examples,
    { size: 3, after: second },
    ['7'],
    6,
    false,
  );
  await checkPage(examples, { size: 3, after }, [], 7, false);
});

test('deleting a row before an offset loses an item; a stable keyset does not', async () => {
  const rows = [10, 20, 30, 40, 50].map((id) => ({
    id: String(id),
    name: `User ${id}`,
  }));
  const before = makeExamples(rows);
  const after = await checkPage(before, { size: 2 }, ['10', '20'], 0, true);
  rows.shift();
  const updated = makeExamples(rows);
  await checkPage(updated, { size: 2, after }, ['40', '50'], 2, false);
  const nextByKey = rows.filter(({ id }) => Number(id) > 20).slice(0, 2);
  assert.deepEqual(
    nextByKey.map(({ id }) => id),
    ['30', '40'],
  );
});
