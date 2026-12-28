import { expect } from 'chai';
import { describe, it } from 'mocha';

import { parse } from '../../language/parser';

import { buildSchema } from '../../utilities/buildASTSchema';

import { execute, executeSync } from '../execute';

describe('Execute: Accepts any iterable as list value', () => {
  function complete(rootValue: mixed) {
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
    function getArgs(..._args: Array<string>) {
      return arguments;
    }
    const listField = getArgs('one', 'two');

    expect(complete({ listField })).to.deep.equal({
      data: { listField: ['one', 'two'] },
    });
  });

  it('Does not accept (Iterable) String-literal as a List value', () => {
    const listField = 'Singular';

    expect(complete({ listField })).to.deep.equal({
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
  function complete(listField: mixed, as: string = '[Int!]') {
    return executeSync({
      schema: buildSchema(`type Query { listField: ${as} }`),
      document: parse('{ listField }'),
      rootValue: { listField },
    });
  }

  function observedNumber(onObserve: () => void) {
    return {
      then(
        onFulfilled?: (value: number) => mixed,
        onRejected?: (error: Error) => mixed,
      ) {
        expect(onRejected).to.be.a('function');
        onObserve();
        return Promise.resolve(2).then(onFulfilled, onRejected);
      },
    };
  }

  function expectListItemError(listField: mixed, index: number, as?: string) {
    expect(complete(listField, as)).to.deep.equal({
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

  function checkDiscardedItems(makeList: (items: Array<mixed>) => mixed) {
    let observed = false;
    const tail = observedNumber(() => {
      observed = true;
    });
    const list = makeList([Promise.resolve(1), null, tail]);
    expectListItemError(list, 1);
    expect(observed).to.equal(true);
  }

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

  it('Skips holes when observing the rest of an array', () => {
    const items = [null];
    items[2] = Promise.reject(new Error('Discarded'));
    expectListItemError(items, 0);
  });

  it('Stops at the first missing index of an array-like object', () => {
    let observed = 0;
    const item = observedNumber(() => {
      ++observed;
    });
    const list = { length: 4 };
    list[0] = null;
    list[1] = item;
    list[3] = item;
    expectListItemError(list, 0);
    expect(observed).to.equal(1);
  });

  it('Stops observing an array-like object if its length becomes invalid', () => {
    const list: any = { length: 2 };
    Object.defineProperty(list, '0', {
      get() {
        list.length = 1.5;
        return null;
      },
    });
    let observed = 0;
    const item = observedNumber(() => {
      ++observed;
    });
    list[1] = item;
    expectListItemError([null, item], 0);
    expectListItemError(list, 0);
    expect(observed).to.equal(1);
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

  it('Observes remaining items in a dense array-like object', () => {
    checkDiscardedItems((items) => {
      const list = { length: items.length };
      items.forEach((value, index) => {
        list[String(index)] = value;
      });
      return list;
    });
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
      [
        observedNumber(() => {
          observed.push('array');
        }),
      ],
      Promise.resolve(
        new Set([
          observedNumber(() => {
            observed.push('set');
          }),
        ]),
      ),
      Promise.resolve(nestedItems()),
    ];
    expectListItemError(list, 0, '[[Int]!]');
    await Promise.resolve();
    expect(observed).to.deep.equal(['array', 'set', 'generator']);
  });

  it('Discards missing and rejected nested lists', () => {
    expectListItemError(
      [null, null, {}, Promise.reject(new Error('Discarded'))],
      0,
      '[[Int]!]',
    );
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

  it('Preserves the item error when an iterator without return throws', () => {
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
    const calls = [];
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
    expect(complete(listField)).to.deep.equal({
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
  async function complete(args: {| listField: mixed, as: string |}) {
    const { listField, as } = args;
    const schema = buildSchema(`type Query { listField: ${as} }`);
    const document = parse('{ listField }');

    const result = await executeQuery(listField);
    // Promise<Array<T>> === Array<T>
    expect(await executeQuery(promisify(listField))).to.deep.equal(result);
    if (Array.isArray(listField)) {
      const listOfPromises = listField.map(promisify);

      // Array<Promise<T>> === Array<T>
      expect(await executeQuery(listOfPromises)).to.deep.equal(result);
      // Promise<Array<Promise<T>>> === Array<T>
      expect(await executeQuery(promisify(listOfPromises))).to.deep.equal(
        result,
      );
    }
    return result;

    function executeQuery(listValue: mixed) {
      return execute({ schema, document, rootValue: { listField: listValue } });
    }

    function promisify(value: mixed): Promise<mixed> {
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
    expect(await complete({ listField, as: '[Int!]' })).to.deep.equal({
      data: { listField: null },
      errors,
    });
    expect(await complete({ listField, as: '[Int!]!' })).to.deep.equal({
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
    expect(await complete({ listField, as: '[Int]!' })).to.deep.equal({
      data: null,
      errors,
    });
    expect(await complete({ listField, as: '[Int!]' })).to.deep.equal({
      data: { listField: null },
    });
    expect(await complete({ listField, as: '[Int!]!' })).to.deep.equal({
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

    expect(await complete({ listField, as: '[Int]' })).to.deep.equal({
      data: { listField: [1, null, 2] },
      errors,
    });
    expect(await complete({ listField, as: '[Int]!' })).to.deep.equal({
      data: { listField: [1, null, 2] },
      errors,
    });
    expect(await complete({ listField, as: '[Int!]' })).to.deep.equal({
      data: { listField: null },
      errors,
    });
    expect(await complete({ listField, as: '[Int!]!' })).to.deep.equal({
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

    expect(await complete({ listField, as: '[Int]' })).to.deep.equal({
      data: { listField: null },
      errors,
    });
    expect(await complete({ listField, as: '[Int]!' })).to.deep.equal({
      data: null,
      errors,
    });
    expect(await complete({ listField, as: '[Int!]' })).to.deep.equal({
      data: { listField: null },
      errors,
    });
    expect(await complete({ listField, as: '[Int!]!' })).to.deep.equal({
      data: null,
      errors,
    });
  });
});
