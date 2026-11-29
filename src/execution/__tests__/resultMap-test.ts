import { describe, it } from 'node:test';

import { assert, expect } from 'chai';

import type { ObjMap } from '../../jsutils/ObjMap.ts';

import { parse } from '../../language/parser.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { graphql } from '../../graphql.ts';

import {
  execute,
  experimentalExecuteIncrementally,
  subscribe,
} from '../execute.ts';
import { legacyExecuteIncrementally } from '../legacyIncremental/legacyExecuteIncrementally.ts';

// The shared constructor is an example of an engine-dependent opt-in factory.
class ResultMap {
  [key: string]: unknown;
}

function createCompactResultMap(): ObjMap<unknown> {
  return Object.setPrototypeOf(new ResultMap(), null);
}

describe('Execution result maps', () => {
  for (const createResultMap of [undefined, createCompactResultMap]) {
    for (const asynchronous of [false, true]) {
      it(`preserves fresh null-prototype maps with ${asynchronous ? 'async' : 'sync'} fields and ${createResultMap ? 'custom' : 'default'} allocation`, async () => {
        const schema = buildSchema(`
        type Query { value: String! child: Child! }
        type Child { value: String! }
      `);
        const value = asynchronous ? () => Promise.resolve('value') : 'value';
        const rootValue = Object.freeze({
          value,
          child: Object.freeze({ value }),
        });
        const document = parse(`{
        __proto__: value
        constructor: value
        toString: value
        first: child { __proto__: value }
        second: child { __proto__: value }
      }`);
        const result = await execute({
          schema,
          document,
          rootValue,
          createResultMap,
        });
        expect(result.errors).to.equal(undefined);
        assert(result.data != null);
        const data = result.data;
        expect(Object.getPrototypeOf(data)).to.equal(null);
        expect(Object.keys(data)).to.deep.equal([
          '__proto__',
          'constructor',
          'toString',
          'first',
          'second',
        ]);
        for (const key of ['__proto__', 'constructor', 'toString']) {
          expect(Object.getOwnPropertyDescriptor(data, key)).to.deep.equal({
            value: 'value',
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        const first = data.first as ObjMap<unknown>;
        const second = data.second as ObjMap<unknown>;
        expect(Object.getPrototypeOf(first)).to.equal(null);
        expect(Object.getPrototypeOf(second)).to.equal(null);
        expect(first).not.to.equal(second);
        const alias = '__proto__';
        first[alias] = 'changed';
        expect(second[alias]).to.equal('value');
        expect(rootValue.child.value).to.equal(value);
        const repeated = await execute({
          schema,
          document,
          rootValue,
          createResultMap,
        });
        expect(repeated.data).not.to.equal(data);
        expect(repeated.errors).to.equal(undefined);
        expect(repeated.data?.first).to.deep.equal(second);
        expect(repeated.data?.first).not.to.equal(second);
      });
    }
  }

  for (const asynchronous of [false, true]) {
    it(`uses the factory for serial mutations with ${asynchronous ? 'async' : 'sync'} fields`, async () => {
      const schema = buildSchema(`
        type Query { value: Int }
        type Mutation { increment: Value! }
        type Value { count: Int! }
      `);
      const maps: Array<ObjMap<unknown>> = [];
      let count = 0;
      const result = await graphql({
        schema,
        source:
          'mutation { first: increment { count } second: increment { count } }',
        rootValue: {
          increment: () => {
            const value = { count: ++count };
            return asynchronous ? Promise.resolve(value) : value;
          },
        },
        createResultMap() {
          const map = createCompactResultMap();
          maps.push(map);
          return map;
        },
      });
      expect(result.errors).to.equal(undefined);
      expect(result.data).to.deep.equal({
        first: { count: 1 },
        second: { count: 2 },
      });
      expect(maps).to.have.lengthOf(3);
      expect(result.data).to.equal(maps[0]);
      expect(result.data?.first).to.equal(maps[1]);
      expect(result.data?.second).to.equal(maps[2]);
    });

    it(`preserves nullable and non-null errors with ${asynchronous ? 'async' : 'sync'} fields`, async () => {
      const schema = buildSchema(`
        type Query { nullable: String required: String! }
      `);
      const fail = () => {
        if (asynchronous) {
          return Promise.reject(new Error('failure'));
        }
        throw new Error('failure');
      };
      await Promise.all(
        ['{ nullable }', '{ required }'].map(async (source) => {
          const args = {
            schema,
            document: parse(source),
            rootValue: { nullable: fail, required: fail },
          };
          const [expected, actual] = await Promise.all([
            execute(args),
            execute({ ...args, createResultMap: createCompactResultMap }),
          ]);
          expect(actual).to.deep.equal(expected);
        }),
      );
    });
  }

  it('allows callers to deliberately choose ordinary objects', async () => {
    const schema = buildSchema('type Query { value: String }');
    const result = await execute({
      schema,
      document: parse('{ value }'),
      rootValue: { value: 'value' },
      createResultMap: () => ({}),
    });
    expect(result.errors).to.equal(undefined);
    expect(result.data).to.deep.equal({ value: 'value' });
    expect(Object.getPrototypeOf(result.data)).to.equal(Object.prototype);
  });

  it('uses the factory for subscription event data', async () => {
    const schema = buildSchema(`
      type Query { value: String }
      type Subscription { event: Value }
      type Value { value: String }
    `);
    const maps: Array<ObjMap<unknown>> = [];
    const stream = await subscribe({
      schema,
      document: parse('subscription { event { value } }'),
      rootValue: {
        async *event() {
          await Promise.resolve();
          yield { event: { value: Promise.resolve('value') } };
        },
      },
      createResultMap() {
        const map = createCompactResultMap();
        maps.push(map);
        return map;
      },
    });
    assert(Symbol.asyncIterator in stream);
    const results = [];
    for await (const result of stream) {
      results.push(result);
    }
    expect(results).to.have.lengthOf(1);
    expect(results[0].errors).to.equal(undefined);
    expect(results[0].data).to.equal(maps[0]);
    expect(results[0].data?.event).to.equal(maps[1]);
    expect(maps).to.have.lengthOf(2);
    expect(maps[1]).to.deep.equal({ value: 'value' });
  });

  for (const executeIncrementally of [
    experimentalExecuteIncrementally,
    legacyExecuteIncrementally,
  ]) {
    it(`uses the factory for deferred data with ${executeIncrementally.name}`, async () => {
      const schema = buildSchema(`
        type Query { child: Child }
        type Child { value: String }
      `);
      const maps: Array<ObjMap<unknown>> = [];
      const result = await executeIncrementally({
        schema,
        document: parse('{ ... @defer { child { value } } }'),
        rootValue: { child: { value: 'value' } },
        createResultMap() {
          const map = createCompactResultMap();
          maps.push(map);
          return map;
        },
      });
      assert('initialResult' in result);
      expect(result.initialResult.data).to.equal(maps[0]);
      const payloads = [];
      for await (const payload of result.subsequentResults) {
        payloads.push(payload);
      }
      expect(payloads).to.have.lengthOf(1);
      const incremental = payloads[0].incremental;
      assert(incremental != null);
      const entry = incremental[0];
      assert('data' in entry);
      expect(entry.data).to.equal(maps[1]);
      expect(entry.data?.child).to.equal(maps[2]);
      expect(maps).to.have.lengthOf(3);
      expect(maps[2]).to.deep.equal({ value: 'value' });
    });
  }
});
