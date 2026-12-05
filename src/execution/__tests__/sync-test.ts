import { describe, it } from 'node:test';

import { expect } from 'chai';

import { expectJSON } from '../../__testUtils__/expectJSON.ts';

import { promiseWithResolvers } from '../../jsutils/promiseWithResolvers.ts';

import { parse } from '../../language/parser.ts';

import type { GraphQLResolveInfo } from '../../type/definition.ts';
import { GraphQLObjectType } from '../../type/definition.ts';
import { GraphQLStreamDirective } from '../../type/directives.ts';
import { GraphQLString } from '../../type/scalars.ts';
import { GraphQLSchema } from '../../type/schema.ts';

import { validate } from '../../validation/validate.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { graphqlSync } from '../../graphql.ts';

import { execute, executeSync } from '../execute.ts';

async function expectPendingMutationAborted(
  executeSynchronously: typeof executeSync | typeof graphqlSync,
) {
  const pending = promiseWithResolvers<string>();
  const finished = promiseWithResolvers<undefined>();
  let resolverSignal: AbortSignal | undefined;
  let nextFieldCalled = false;
  const source = 'mutation { first second }';
  expect(() =>
    executeSynchronously({
      schema: buildSchema(
        'type Query { noop: String } type Mutation { first: String second: String }',
      ),
      source,
      document: parse(source),
      rootValue: {
        first(_args: unknown, _context: unknown, info: GraphQLResolveInfo) {
          resolverSignal = info.getAbortSignal();
          return pending.promise;
        },
        second() {
          nextFieldCalled = true;
        },
      },
      hooks: { asyncWorkFinished: () => finished.resolve(undefined) },
    }),
  ).to.throw('GraphQL execution failed to complete synchronously.');
  expect(resolverSignal?.aborted).to.equal(true);
  pending.resolve('done');
  await finished.promise;
  expect(nextFieldCalled).to.equal(false);
}

describe('Execute: synchronously when possible', () => {
  const schema = new GraphQLSchema({
    query: new GraphQLObjectType({
      name: 'Query',
      fields: {
        syncField: {
          type: GraphQLString,
          resolve(rootValue) {
            return rootValue;
          },
        },
        asyncField: {
          type: GraphQLString,
          resolve(rootValue) {
            return Promise.resolve(rootValue);
          },
        },
      },
    }),
    mutation: new GraphQLObjectType({
      name: 'Mutation',
      fields: {
        syncMutationField: {
          type: GraphQLString,
          resolve(rootValue) {
            return rootValue;
          },
        },
      },
    }),
  });

  it('does not return a Promise for initial errors', () => {
    const doc = 'fragment Example on Query { syncField }';
    const result = execute({
      schema,
      document: parse(doc),
      rootValue: 'rootValue',
    });
    expectJSON(result).toDeepEqual({
      errors: [{ message: 'Must provide an operation.' }],
    });
  });

  it('does not return a Promise if fields are all synchronous', () => {
    const doc = 'query Example { syncField }';
    const result = execute({
      schema,
      document: parse(doc),
      rootValue: 'rootValue',
    });
    expect(result).to.deep.equal({ data: { syncField: 'rootValue' } });
  });

  it('does not return a Promise if mutation fields are all synchronous', () => {
    const doc = 'mutation Example { syncMutationField }';
    const result = execute({
      schema,
      document: parse(doc),
      rootValue: 'rootValue',
    });
    expect(result).to.deep.equal({ data: { syncMutationField: 'rootValue' } });
  });

  it('returns a Promise if any field is asynchronous', async () => {
    const doc = 'query Example { syncField, asyncField }';
    const result = execute({
      schema,
      document: parse(doc),
      rootValue: 'rootValue',
    });
    expect(result).to.be.instanceOf(Promise);
    expect(await result).to.deep.equal({
      data: { syncField: 'rootValue', asyncField: 'rootValue' },
    });
  });

  describe('aborting an asynchronous mutation during synchronous execution', () => {
    it('aborts pending work before executeSync throws', () =>
      expectPendingMutationAborted(executeSync));

    it('aborts pending work before graphqlSync throws', () =>
      expectPendingMutationAborted(graphqlSync));
  });

  it('preserves the schema policy of each synchronous entry point', () => {
    const streamSchema = new GraphQLSchema({
      ...schema.toConfig(),
      directives: [GraphQLStreamDirective],
    });
    const source = '{ syncField }';
    expect(
      executeSync({
        schema: streamSchema,
        document: parse(source),
        rootValue: 'ok',
      }),
    ).to.deep.equal({ data: { syncField: 'ok' } });
    expect(() => graphqlSync({ schema: streamSchema, source })).to.throw(
      'The provided schema unexpectedly contains experimental directives',
    );
  });

  describe('executeSync', () => {
    it('does not return a Promise for sync execution', () => {
      const doc = 'query Example { syncField }';
      const result = executeSync({
        schema,
        document: parse(doc),
        rootValue: 'rootValue',
      });
      expect(result).to.deep.equal({ data: { syncField: 'rootValue' } });
    });

    it('throws if encountering async execution', () => {
      const doc = 'query Example { syncField, asyncField }';
      expect(() => {
        executeSync({
          schema,
          document: parse(doc),
          rootValue: 'rootValue',
        });
      }).to.throw('GraphQL execution failed to complete synchronously.');
    });

    it('throws if encountering async iterable execution', () => {
      const doc = `
        query Example {
          ...deferFrag @defer(label: "deferLabel")
        }
        fragment deferFrag on Query {
          syncField
        }
      `;
      expect(() => {
        executeSync({
          schema,
          document: parse(doc),
          rootValue: 'rootValue',
        });
      }).to.throw('GraphQL execution failed to complete synchronously.');
    });
  });

  describe('graphqlSync', () => {
    it('report errors raised during schema validation', () => {
      const badSchema = new GraphQLSchema({});
      const result = graphqlSync({
        schema: badSchema,
        source: '{ __typename }',
      });
      expectJSON(result).toDeepEqual({
        errors: [{ message: 'Query root type must be provided.' }],
      });
    });

    it('does not return a Promise for syntax errors', () => {
      const doc = 'fragment Example on Query { { { syncField }';
      const result = graphqlSync({
        schema,
        source: doc,
      });
      expectJSON(result).toDeepEqual({
        errors: [
          {
            message: 'Syntax Error: Expected Name, found "{".',
            locations: [{ line: 1, column: 29 }],
          },
        ],
      });
    });

    it('does not return a Promise for validation errors', () => {
      const doc = 'fragment Example on Query { unknownField }';
      const validationErrors = validate(schema, parse(doc));
      const result = graphqlSync({
        schema,
        source: doc,
      });
      expect(result).to.deep.equal({ errors: validationErrors });
    });

    it('does not return a Promise for sync execution', () => {
      const doc = 'query Example { syncField }';
      const result = graphqlSync({
        schema,
        source: doc,
        rootValue: 'rootValue',
      });
      expect(result).to.deep.equal({ data: { syncField: 'rootValue' } });
    });

    it('throws if encountering async execution', () => {
      const doc = 'query Example { syncField, asyncField }';
      expect(() => {
        graphqlSync({
          schema,
          source: doc,
          rootValue: 'rootValue',
        });
      }).to.throw('GraphQL execution failed to complete synchronously.');
    });
  });
});
