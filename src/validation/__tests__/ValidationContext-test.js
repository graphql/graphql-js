import { expect } from 'chai';
import { describe, it } from 'mocha';

import { Kind } from '../../language/kinds';
import { parse } from '../../language/parser';

import {
  ASTValidationContext,
  SDLValidationContext,
} from '../ValidationContext';

describe('ValidationContext', () => {
  it('collects shared fragments once across selected operations', () => {
    const doc = parse(`
      query First { ...A ...Missing }
      query Second { ...B }
      query Other { ...C }
      fragment A on Query { ...Shared }
      fragment B on Query { ...Shared }
      fragment C on Query { name }
      fragment Shared on Query { name }
    `);
    const context = new ASTValidationContext(doc, expect.fail);
    const operations = [];
    for (const def of doc.definitions) {
      if (def.kind === Kind.OPERATION_DEFINITION) {
        operations.push(def);
      }
    }
    const fragments = context.getRecursivelyReferencedFragmentsForOperations(
      operations.slice(0, 2),
    );
    expect(fragments.map((fragment) => fragment.name.value)).to.deep.equal([
      'A',
      'B',
      'Shared',
    ]);
    expect(context.getRecursivelyReferencedFragmentsForOperations()).to.equal(
      context.getRecursivelyReferencedFragmentsForOperations(operations),
    );
  });
});

describe('SDLValidationContext', () => {
  it('allows suggestions by default', () => {
    const ast = parse('type Query { name: String }');
    const context = new SDLValidationContext(ast, null, expect.fail);
    expect(context.hideSuggestions).to.equal(false);
  });
});
