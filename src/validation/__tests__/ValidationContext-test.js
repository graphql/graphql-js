import { expect } from 'chai';
import { describe, it } from 'mocha';

import { parse } from '../../language/parser';

import { SDLValidationContext } from '../ValidationContext';

describe('SDLValidationContext', () => {
  it('allows suggestions by default', () => {
    const ast = parse('type Query { name: String }');
    const context = new SDLValidationContext(ast, null, expect.fail);
    expect(context.hideSuggestions).to.equal(false);
  });
});
