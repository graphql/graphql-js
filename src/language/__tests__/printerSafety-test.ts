import { expect } from 'chai';
import { describe, it } from 'mocha';

import type { SelectionSetNode, TypeNode, ValueNode } from '../ast';
import { Kind } from '../kinds';
import { parse, parseValue } from '../parser';
import { print, printForError } from '../printer';
import { reduce } from '../reducer';

describe('Printer: bounded indentation and iterative reduction', () => {
  it('limits indentation only when requested', () => {
    const ast = parse('{ a { b { c } } }');
    expect(print(ast, { maxIndentDepth: 0 })).to.equal('{ a { b { c } } }');
    expect(print(ast, { maxIndentDepth: 1 })).to.equal('{\n  a { b { c } }\n}');
    expect(print(ast, {})).to.equal(print(ast));
  });
  it('keeps block string line breaks', () => {
    const ast = parseValue('"""first\nsecond"""');
    expect(print(ast, { maxIndentDepth: 0 })).to.equal(print(ast));
  });
  it('caps indentation at 100 levels when requested', () => {
    let selectionSet: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [],
    };
    for (let i = 0; i < 300; i++) {
      selectionSet = {
        kind: Kind.SELECTION_SET,
        selections: [
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: 'a' },
            selectionSet,
          },
        ],
      };
    }
    const full = print(selectionSet);
    const bounded = print(selectionSet, { maxIndentDepth: 100 });
    expect(full).to.include('\n' + ' '.repeat(201));
    expect(bounded).to.include('\n' + ' '.repeat(200));
    expect(bounded).not.to.include('\n' + ' '.repeat(201));
    expect(bounded.replace(/\s/g, '')).to.equal(full.replace(/\s/g, ''));
  });
  it('truncates error previews only when they exceed 1000 characters', () => {
    const exact = parseValue('"' + 'a'.repeat(998) + '"');
    expect(printForError(exact)).to.equal(print(exact));

    const longer = parseValue('"' + 'a'.repeat(999) + '"');
    expect(printForError(longer)).to.equal(
      print(longer).slice(0, 1000) + '...',
    );
  });

  it('skips later items when one escaped string fills the preview', () => {
    const last = { ...parseValue('1') };
    const values = [parseValue('"' + '\\n'.repeat(600) + '"'), last];
    const printed = print({ kind: Kind.LIST, values });
    Object.defineProperty(last, 'kind', {
      get() {
        throw new Error('Unexpected read');
      },
    });
    expect(printForError({ kind: Kind.LIST, values })).to.equal(
      printed.slice(0, 1000) + '...',
    );
  });

  it('counts nested values once and skips items beyond the preview', () => {
    const item = parseValue('["' + 'a'.repeat(400) + '"]');
    const last = { ...parseValue('1') };
    const values = [item, item, item, last];
    const printed = print({ kind: Kind.LIST, values });
    Object.defineProperty(last, 'kind', {
      get() {
        throw new Error('Unexpected read');
      },
    });
    expect(printForError({ kind: Kind.LIST, values })).to.equal(
      printed.slice(0, 1000) + '...',
    );
  });

  it('preserves the opening of a long block string in a preview', () => {
    const text = 'a'.repeat(1001);
    for (const value of [text, ' ' + text, ' ' + text + '\nb', text + '\\']) {
      const block = parseValue('"""' + value + '\n"""');
      expect(printForError(block)).to.equal(
        print(block).slice(0, 1000) + '...',
      );
    }
  });

  it('keeps a whole Unicode character at the error preview boundary', () => {
    const prefix = '"' + 'a'.repeat(997);
    const emoji = '\u{1F600}';
    expect(printForError(parseValue(prefix + emoji + 'x"'))).to.equal(
      prefix + emoji + '...',
    );
    expect(printForError(parseValue(prefix + 'a' + emoji + 'x"'))).to.equal(
      prefix + 'a...',
    );
  });

  it('truncates lists and multiline block strings in error previews', () => {
    const list = parseValue('[' + '1 '.repeat(2100) + ']');
    const blockString = parseValue('[["""' + 'a\n'.repeat(750) + '"""]]');
    for (const value of [list, blockString]) {
      expect(printForError(value)).to.equal(
        print(value).slice(0, 1000) + '...',
      );
    }
  });

  it('prints deeply nested types without recursion', () => {
    let type: TypeNode = {
      kind: Kind.NAMED_TYPE,
      name: { kind: Kind.NAME, value: 'T' },
    };
    for (let i = 0; i < 10000; i++) {
      type = { kind: Kind.LIST_TYPE, type };
    }
    expect(print(type)).to.equal('['.repeat(10000) + 'T' + ']'.repeat(10000));
  });
  it('finishes the current object field and skips later array entries at the node limit', () => {
    const visited: Array<string> = [];
    reduce(
      parseValue('[{ a: 1, b: 2 }, 3]'),
      {
        Name: (node) => visited.push(node.value),
        IntValue: (node) => visited.push(node.value),
      },
      3,
    );
    expect(visited).to.deep.equal(['a', '1']);
  });

  it('does not mutate frozen or shared input nodes', () => {
    const value = Object.freeze(parseValue('[1, 2]'));
    const ast: ValueNode = Object.freeze({
      kind: Kind.LIST,
      values: Object.freeze([value, value]),
    });
    expect(print(ast)).to.equal('[[1, 2], [1, 2]]');
    expect(print(ast)).to.equal('[[1, 2], [1, 2]]');
  });
  it('keeps missing and non-node reduction results', () => {
    expect(reduce(parseValue('1'), {})).to.equal(undefined);
    expect(
      reduce<unknown>(parseValue('[1, 2]'), {
        IntValue: () => null,
        ListValue: (node) => node.values,
      }),
    ).to.deep.equal([null, null]);
  });
});
