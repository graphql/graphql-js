import { expect } from 'chai';
import { describe, it } from 'mocha';

import { ignoreRejection } from '../ignoreRejection';

describe('ignoreRejection', () => {
  it('observes a discarded promise', () => {
    ignoreRejection(Promise.reject(new Error('discarded')));
  });

  it('ignores a synchronous error while registering the handler', () => {
    const value = {
      then() {
        throw new Error('cannot register handler');
      },
    };
    expect(() => ignoreRejection(value)).not.to.throw();
  });

  it('accepts synchronous cleanup results', () => {
    expect(() => ignoreRejection(undefined)).not.to.throw();
  });
});
