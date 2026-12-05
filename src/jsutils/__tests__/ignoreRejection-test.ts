import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { expect } from 'chai';

import { ignoreRejection } from '../ignoreRejection.ts';
import { promiseWithResolvers } from '../promiseWithResolvers.ts';

describe('ignoreRejection', () => {
  it('observes a discarded promise that later rejects', async () => {
    const { promise, reject } = promiseWithResolvers<undefined>();
    ignoreRejection(promise);
    reject(new Error('discarded'));

    // Give Node a turn to report an unhandled rejection.
    await setImmediate();
  });

  it('observes a callable promise-like with only a then method', async () => {
    const { promise, reject } = promiseWithResolvers<undefined>();
    const value = Object.assign(() => undefined, {
      then: promise.then.bind(promise),
    });
    ignoreRejection(value);
    reject(new Error('discarded'));
    await setImmediate();
  });

  it('preserves the original outcome if registering a handler throws', () => {
    const value = {
      then() {
        throw new Error('cannot register handler');
      },
    };
    expect(() => ignoreRejection(value)).not.to.throw();
  });
});
