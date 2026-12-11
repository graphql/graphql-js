import { expect } from 'chai';
import { describe, it } from 'mocha';

import dedent from '../../__testUtils__/dedent';

import { Source } from '../source';
import { printSourceLocation } from '../printLocation';

describe('printSourceLocation', () => {
  it('prints minified documents', () => {
    const minifiedSource = new Source(
      'query SomeMinifiedQueryWithErrorInside($foo:String!=FIRST_ERROR_HERE$bar:String){someField(foo:$foo bar:$bar baz:SECOND_ERROR_HERE){fieldA fieldB{fieldC fieldD...on THIRD_ERROR_HERE}}}',
    );

    const firstLocation = printSourceLocation(minifiedSource, {
      line: 1,
      column: minifiedSource.body.indexOf('FIRST_ERROR_HERE') + 1,
    });
    expect(firstLocation + '\n').to.equal(dedent`
      GraphQL request:1:53
      1 | query SomeMinifiedQueryWithErrorInside($foo:String!=FIRST_ERROR_HERE$bar:String)
        |                                                     ^
        | {someField(foo:$foo bar:$bar baz:SECOND_ERROR_HERE){fieldA fieldB{fieldC fieldD.
    `);

    const secondLocation = printSourceLocation(minifiedSource, {
      line: 1,
      column: minifiedSource.body.indexOf('SECOND_ERROR_HERE') + 1,
    });
    expect(secondLocation + '\n').to.equal(dedent`
      GraphQL request:1:114
      1 | query SomeMinifiedQueryWithErrorInside($foo:String!=FIRST_ERROR_HERE$bar:String)
        | {someField(foo:$foo bar:$bar baz:SECOND_ERROR_HERE){fieldA fieldB{fieldC fieldD.
        |                                  ^
        | ..on THIRD_ERROR_HERE}}}
    `);

    const thirdLocation = printSourceLocation(minifiedSource, {
      line: 1,
      column: minifiedSource.body.indexOf('THIRD_ERROR_HERE') + 1,
    });
    expect(thirdLocation + '\n').to.equal(dedent`
      GraphQL request:1:166
      1 | query SomeMinifiedQueryWithErrorInside($foo:String!=FIRST_ERROR_HERE$bar:String)
        | {someField(foo:$foo bar:$bar baz:SECOND_ERROR_HERE){fieldA fieldB{fieldC fieldD.
        | ..on THIRD_ERROR_HERE}}}
        |      ^
    `);
  });

  it('prints the opening chunks and the chunks around a distant column', () => {
    const [a, b, c, d, e] = Array.from('abcde', (char) => char.repeat(80));
    const source = new Source(
      a + b + '-'.repeat(1600) + c + d + e + 'end',
      'Example',
      { line: 12, column: 1 },
    );
    const result = printSourceLocation(source, { line: 1, column: 1920 });
    expect(result + '\n').to.equal(dedent`
      Example:12:1920
      12 | ${a}
         | ${b}
      [...1,600 columns omitted...]
         | ${c}
         | ${d}
         | ${' '.repeat(79)}^
         | ${e}
    `);
  });

  it('keeps surrogate pairs together at the gap and the caret', () => {
    const a = 'a'.repeat(80);
    const b = 'b'.repeat(79);
    const c = 'c'.repeat(79);
    const source = new Source(
      a + b + '\u{1F600}' + '-'.repeat(79) + c + '\u{1F600}',
    );
    const result = printSourceLocation(source, { line: 1, column: 320 });
    expect(result + '\n').to.equal(dedent`
      GraphQL request:1:320
      1 | ${a}
        | ${b}
      [...81 columns omitted...]
        | ${c}
        | \u{1F600}
        | ^
    `);
  });

  it('shortens long lines on either side of the location', () => {
    const start = 'a'.repeat(160);
    const end = 'b'.repeat(80);
    const before = start + '-'.repeat(1600) + end;
    const gap = '\u{1F600}' + '-'.repeat(100) + '\u{1F600}';
    const after = start.slice(1) + gap + end.slice(1);
    const source = new Source(`${before}\n!\n${after}`);
    const result = printSourceLocation(source, { line: 2, column: 1 });
    expect(result + '\n').to.equal(dedent`
      GraphQL request:2:1
      1 | ${start}[...1,600 columns omitted...]${end}
      2 | !
        | ^
      3 | ${start.slice(1)}[...104 columns omitted...]${end.slice(1)}
    `);
  });

  it('prints adjoining chunks without an omission marker at EOF', () => {
    const chunk = 'x'.repeat(80);
    const source = new Source(chunk.repeat(4));
    const result = printSourceLocation(source, { line: 1, column: 321 });
    expect(result + '\n').to.equal(dedent`
      GraphQL request:1:321
      1 | ${chunk}
        | ${chunk}
        | ${chunk}
        | ${chunk}
        | ${' '.repeat(80)}^
    `);
  });

  it('prints minified locations at 80-character boundaries', () => {
    const source = new Source('a'.repeat(80) + 'b'.repeat(80) + 'c'.repeat(40));

    for (const [column, nextLine] of [
      [80, 'b'.repeat(80)],
      [160, 'c'.repeat(40)],
    ]) {
      const result = printSourceLocation(source, { line: 1, column });
      const lines = result.split('\n');
      expect(lines[lines.length - 2]).to.equal(`  | ${' '.repeat(79)}^`);
      expect(lines[lines.length - 1]).to.equal(`  | ${nextLine}`);
    }
  });

  it('prints minified locations just after 80-character boundaries', () => {
    const source = new Source(
      'a'.repeat(80) + 'b'.repeat(80) + 'c'.repeat(80) + 'd'.repeat(40),
    );

    for (const [column, previousLine] of [
      [81, 'b'.repeat(80)],
      [161, 'c'.repeat(80)],
    ]) {
      const result = printSourceLocation(source, { line: 1, column });
      const lines = result.split('\n');
      expect(lines[lines.length - 3]).to.equal(`  | ${previousLine}`);
      expect(lines[lines.length - 2]).to.equal('  | ^');
    }
  });

  it('prints EOF after the final minified chunk', () => {
    const source = new Source('a'.repeat(80) + 'b'.repeat(80));
    const result = printSourceLocation(source, { line: 1, column: 161 });

    expect(result).to.equal(
      [
        'GraphQL request:1:161',
        `1 | ${'a'.repeat(80)}`,
        `  | ${'b'.repeat(80)}`,
        `  | ${' '.repeat(80)}^`,
      ].join('\n'),
    );
  });

  it('prints single digit line number with no padding', () => {
    const result = printSourceLocation(
      new Source('*', 'Test', { line: 9, column: 1 }),
      { line: 1, column: 1 },
    );

    expect(result + '\n').to.equal(dedent`
      Test:9:1
      9 | *
        | ^
    `);
  });

  it('prints an line numbers with correct padding', () => {
    const result = printSourceLocation(
      new Source('*\n', 'Test', { line: 9, column: 1 }),
      { line: 1, column: 1 },
    );

    expect(result + '\n').to.equal(dedent`
      Test:9:1
       9 | *
         | ^
      10 |
    `);
  });
  it('pads the first line when printing it as context', () => {
    const source = new Source('one\r\ntwo', 'Embedded', {
      line: 1,
      column: 4,
    });
    const result = printSourceLocation(source, { line: 2, column: 1 });

    expect(result + '\n').to.equal(dedent`
      Embedded:2:1
      1 |    one
      2 | two
        | ^
    `);
  });
});
