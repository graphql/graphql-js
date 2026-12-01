import { expect } from 'chai';
import { describe, it } from 'mocha';

import { expectJSON } from '../../__testUtils__/expectJSON';

import { parse } from '../../language/parser';

import { buildSchema } from '../../utilities/buildASTSchema';

import { execute, executeSync } from '../execute';

describe('Execute: Accepts any iterable as list value', () => {
  function complete(rootValue: unknown) {
    return executeSync({
      schema: buildSchema('type Query { listField: [String] }'),
      document: parse('{ listField }'),
      rootValue,
    });
  }

  it('Accepts a Set as a List value', () => {
    const listField = new Set(['apple', 'banana', 'apple', 'coconut']);

    expect(complete({ listField })).to.deep.equal({
      data: { listField: ['apple', 'banana', 'coconut'] },
    });
  });

  it('Accepts an Generator function as a List value', () => {
    function* listField() {
      yield 'one';
      yield 2;
      yield true;
    }

    expect(complete({ listField })).to.deep.equal({
      data: { listField: ['one', '2', 'true'] },
    });
  });

  it('Accepts function arguments as a List value', () => {
    function getArgs(..._args: ReadonlyArray<string>) {
      return arguments;
    }
    const listField = getArgs('one', 'two');

    expect(complete({ listField })).to.deep.equal({
      data: { listField: ['one', 'two'] },
    });
  });

  it('Does not accept (Iterable) String-literal as a List value', () => {
    const listField = 'Singular';

    expectJSON(complete({ listField })).toDeepEqual({
      data: { listField: null },
      errors: [
        {
          message:
            'Expected Iterable, but did not find one for field "Query.listField".',
          locations: [{ line: 1, column: 3 }],
          path: ['listField'],
        },
      ],
    });
  });
});

describe('Execute: Discarded list items', () => {
  function complete(listField: unknown, as: string = '[Int!]') {
    return executeSync({
      schema: buildSchema(`type Query { listField: ${as} }`),
      document: parse('{ listField }'),
      rootValue: { listField },
    });
  }

  function observedNumber(onObserve: () => void) {
    return {
      then(
        onFulfilled?: (value: number) => unknown,
        onRejected?: (error: Error) => unknown,
      ) {
        if (typeof onRejected === 'function') {
          onObserve();
        }
        return Promise.resolve(2).then(onFulfilled, onRejected);
      },
    };
  }

  function expectListItemError(listField: unknown, index: number, as?: string) {
    expectJSON(complete(listField, as)).toDeepEqual({
      data: { listField: null },
      errors: [
        {
          message: 'Cannot return null for non-nullable field Query.listField.',
          locations: [{ line: 1, column: 3 }],
          path: ['listField', index],
        },
      ],
    });
  }

  function checkDiscardedItems(makeList: (items: Array<unknown>) => unknown) {
    let observed = false;
    const tail = observedNumber(() => {
      observed = true;
    });
    const list = makeList([Promise.resolve(1), null, tail]);
    expectListItemError(list, 1);
    expect(observed).to.equal(true);
  }

  it('Preserves the item error when reading the remaining iterator throws', () => {
    const items = [null].values();
    const list = {
      [Symbol.iterator]: () => ({
        next() {
          const step = items.next();
          if (step.done) {
            throw new Error('Cannot read');
          }
          return step;
        },
      }),
    };
    expectListItemError(list, 0);
  });

  it('Observes a pending item when the next pull throws', () => {
    function* items() {
      yield Promise.reject(new Error('Item failed'));
      throw new Error('Cannot read');
    }

    const result = complete(items());
    expect(result.errors?.map((error) => error.message)).to.deep.equal([
      'Cannot read',
    ]);
  });

  it('Observes remaining array items after a non-null item fails', () => {
    checkDiscardedItems((items) => items);
  });

  it('Observes unread promises in an iterator without return()', () => {
    checkDiscardedItems((items) => items.values());
  });

  it('Observes unread promises yielded by a generator', () => {
    checkDiscardedItems(function* values(items) {
      yield* items;
    });
  });

  it('Observes remaining Set items after a non-null item fails', () => {
    checkDiscardedItems((items) => new Set(items));
  });

  it('Keeps the item error when a discarded list cannot create an iterator', () => {
    const list = {
      [Symbol.iterator]() {
        throw new Error('Cannot create iterator');
      },
    };
    expectListItemError([null, list], 0, '[[Int]!]');
  });

  it('Observes items inside discarded lists and promised lists', async () => {
    const observed: Array<string> = [];
    function* nestedItems() {
      yield observedNumber(() => {
        observed.push('generator');
      });
    }
    const list = [
      null,
      [observedNumber(() => observed.push('array'))],
      Promise.resolve(new Set([observedNumber(() => observed.push('set'))])),
      Promise.resolve(nestedItems()),
    ];
    expectListItemError(list, 0, '[[Int]!]');
    await Promise.resolve();
    expect(observed).to.deep.equal(['array', 'set', 'generator']);
  });

  it('Closes a discarded nested iterator when its pull fails', () => {
    const calls: Array<string> = [];
    const nested = {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        calls.push('next');
        throw new Error('Cannot read');
      },
      return() {
        calls.push('return');
        return { done: true };
      },
    };
    expectListItemError([null, nested], 0, '[[Int]!]');
    expect(calls).to.deep.equal(['next', 'return']);
  });

  it('Observes a rejected return when draining an interrupted list fails', () => {
    let pulls = 0;
    let closed = false;
    const list = {
      [Symbol.iterator]: () => ({
        next() {
          if (++pulls === 1) {
            return { value: null };
          }
          throw new Error('Cannot read');
        },
        return() {
          closed = true;
          return Promise.reject(new Error('Cannot close'));
        },
      }),
    };
    expectListItemError(list, 0);
    expect(closed).to.equal(true);
  });

  it('Closes a list after a failed pull and preserves the original error', () => {
    const calls: Array<string> = [];
    const listField = {
      [Symbol.iterator]() {
        return this;
      },
      next() {
        calls.push('next');
        throw new Error('Cannot read');
      },
      return() {
        calls.push('return');
        throw new Error('Cannot close');
      },
    };
    expectJSON(complete(listField)).toDeepEqual({
      data: { listField: null },
      errors: [
        {
          message: 'Cannot read',
          locations: [{ line: 1, column: 3 }],
          path: ['listField'],
        },
      ],
    });
    expect(calls).to.deep.equal(['next', 'return']);
  });

  it('Drains a generator after a non-null item fails', () => {
    const calls: Array<string> = [];
    function* values() {
      try {
        yield null;
        calls.push('next');
      } finally {
        calls.push('finally');
      }
    }
    expectListItemError(values(), 0);
    expect(calls).to.deep.equal(['next', 'finally']);
  });
});

describe('Execute: Handles list nullability', () => {
  async function complete(args: { listField: unknown; as: string }) {
    const { listField, as } = args;
    const schema = buildSchema(`type Query { listField: ${as} }`);
    const document = parse('{ listField }');

    const result = await executeQuery(listField);
    // Promise<Array<T>> === Array<T>
    expectJSON(await executeQuery(promisify(listField))).toDeepEqual(result);
    if (Array.isArray(listField)) {
      const listOfPromises = listField.map(promisify);

      // Array<Promise<T>> === Array<T>
      expectJSON(await executeQuery(listOfPromises)).toDeepEqual(result);
      // Promise<Array<Promise<T>>> === Array<T>
      expectJSON(await executeQuery(promisify(listOfPromises))).toDeepEqual(
        result,
      );
    }
    return result;

    function executeQuery(listValue: unknown) {
      return execute({ schema, document, rootValue: { listField: listValue } });
    }

    function promisify(value: unknown): Promise<unknown> {
      return value instanceof Error
        ? Promise.reject(value)
        : Promise.resolve(value);
    }
  }

  it('Contains values', async () => {
    const listField = [1, 2];

    expect(await complete({ listField, as: '[Int]' })).to.deep.equal({
      data: { listField: [1, 2] },
    });
    expect(await complete({ listField, as: '[Int]!' })).to.deep.equal({
      data: { listField: [1, 2] },
    });
    expect(await complete({ listField, as: '[Int!]' })).to.deep.equal({
      data: { listField: [1, 2] },
    });
    expect(await complete({ listField, as: '[Int!]!' })).to.deep.equal({
      data: { listField: [1, 2] },
    });
  });

  it('Contains null', async () => {
    const listField = [1, null, 2];
    const errors = [
      {
        message: 'Cannot return null for non-nullable field Query.listField.',
        locations: [{ line: 1, column: 3 }],
        path: ['listField', 1],
      },
    ];

    expect(await complete({ listField, as: '[Int]' })).to.deep.equal({
      data: { listField: [1, null, 2] },
    });
    expect(await complete({ listField, as: '[Int]!' })).to.deep.equal({
      data: { listField: [1, null, 2] },
    });
    expectJSON(await complete({ listField, as: '[Int!]' })).toDeepEqual({
      data: { listField: null },
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int!]!' })).toDeepEqual({
      data: null,
      errors,
    });
  });

  it('Returns null', async () => {
    const listField = null;
    const errors = [
      {
        message: 'Cannot return null for non-nullable field Query.listField.',
        locations: [{ line: 1, column: 3 }],
        path: ['listField'],
      },
    ];

    expect(await complete({ listField, as: '[Int]' })).to.deep.equal({
      data: { listField: null },
    });
    expectJSON(await complete({ listField, as: '[Int]!' })).toDeepEqual({
      data: null,
      errors,
    });
    expect(await complete({ listField, as: '[Int!]' })).to.deep.equal({
      data: { listField: null },
    });
    expectJSON(await complete({ listField, as: '[Int!]!' })).toDeepEqual({
      data: null,
      errors,
    });
  });

  it('Contains error', async () => {
    const listField = [1, new Error('bad'), 2];
    const errors = [
      {
        message: 'bad',
        locations: [{ line: 1, column: 3 }],
        path: ['listField', 1],
      },
    ];

    expectJSON(await complete({ listField, as: '[Int]' })).toDeepEqual({
      data: { listField: [1, null, 2] },
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int]!' })).toDeepEqual({
      data: { listField: [1, null, 2] },
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int!]' })).toDeepEqual({
      data: { listField: null },
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int!]!' })).toDeepEqual({
      data: null,
      errors,
    });
  });

  it('Results in error', async () => {
    const listField = new Error('bad');
    const errors = [
      {
        message: 'bad',
        locations: [{ line: 1, column: 3 }],
        path: ['listField'],
      },
    ];

    expectJSON(await complete({ listField, as: '[Int]' })).toDeepEqual({
      data: { listField: null },
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int]!' })).toDeepEqual({
      data: null,
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int!]' })).toDeepEqual({
      data: { listField: null },
      errors,
    });
    expectJSON(await complete({ listField, as: '[Int!]!' })).toDeepEqual({
      data: null,
      errors,
    });
  });
});
