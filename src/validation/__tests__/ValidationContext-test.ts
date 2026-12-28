import { describe, it } from 'node:test';

import { expect } from 'chai';

import { Kind } from '../../language/kinds.ts';
import { parse } from '../../language/parser.ts';

import { GraphQLSchema } from '../../type/schema.ts';

import { TypeInfo } from '../../utilities/TypeInfo.ts';

import {
  ASTValidationContext,
  SDLValidationContext,
  ValidationContext,
} from '../ValidationContext.ts';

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
    const context = new ASTValidationContext(doc, () => undefined);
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

  it('can be Object.toStringified', () => {
    const schema = new GraphQLSchema({});
    const typeInfo = new TypeInfo(schema);
    const ast = parse('{ foo }');
    const onError = () => undefined;

    const astContext = new ASTValidationContext(ast, onError);
    expect(Object.prototype.toString.call(astContext)).to.equal(
      '[object ASTValidationContext]',
    );

    const sdlContext = new SDLValidationContext(ast, schema, onError);
    expect(Object.prototype.toString.call(sdlContext)).to.equal(
      '[object SDLValidationContext]',
    );

    const context = new ValidationContext(schema, ast, typeInfo, onError);
    expect(Object.prototype.toString.call(context)).to.equal(
      '[object ValidationContext]',
    );
  });

  it('supports the deprecated hideSuggestions boolean argument', () => {
    const schema = new GraphQLSchema({});
    const typeInfo = new TypeInfo(schema);
    const ast = parse('{ foo }');
    const onError = () => undefined;

    const context = new ValidationContext(schema, ast, typeInfo, onError, true);
    expect(context.hideSuggestions).to.equal(true);
  });
});
