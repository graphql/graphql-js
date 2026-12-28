import { describe, it } from 'node:test';

import { expectJSON } from '../../__testUtils__/expectJSON.ts';

import { parse } from '../../language/parser.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { SingleFieldSubscriptionsRule } from '../rules/SingleFieldSubscriptionsRule.ts';
import { validate } from '../validate.ts';

import {
  expectValidationErrorsWithSchema,
  withRemainingFragmentWork,
} from './harness.ts';

function expectErrors(queryStr: string) {
  return expectValidationErrorsWithSchema(
    schema,
    SingleFieldSubscriptionsRule,
    queryStr,
  );
}

function expectValid(queryStr: string) {
  expectErrors(queryStr).toDeepEqual([]);
}

const schema = buildSchema(`
  type Message {
    body: String
    sender: String
  }

  type SubscriptionRoot {
    importantEmails: [String]
    notImportantEmails: [String]
    moreImportantEmails: [String]
    spamEmails: [String]
    deletedEmails: [String]
    newMessage: Message
  }

  type QueryRoot {
    dummy: String
  }

  schema {
    query: QueryRoot
    subscription: SubscriptionRoot
  }
`);

describe('Validate: Subscriptions with single field', () => {
  it('leaves invalid @defer arguments to other rules', () => {
    expectValid(`
      subscription {
        ... @defer(if: 1) {
          importantEmails
        }
      }
    `);
  });

  it('counts repeated subscription directives without their arguments', () => {
    const document = parse(`
      subscription Emails { ...Inbox }
      subscription MoreEmails { ...Inbox }
      fragment Inbox on SubscriptionRoot {
        ... @defer(if: false, label: "inbox") { importantEmails }
      }
    `);
    // The second visit reads two selections and one directive.
    function check(work: number) {
      return validate(schema, document, [
        withRemainingFragmentWork(work),
        SingleFieldSubscriptionsRule,
      ]);
    }
    expectJSON(check(3)).toDeepEqual([]);
    expectJSON(check(2)).toDeepEqual([{ message: 'Validation aborted.' }]);
  });

  it('charges repeated subscription scans with only the subscription rule', () => {
    const document = parse(`
      subscription Emails { ...Inbox }
      subscription MoreEmails { ...Inbox }
      fragment Inbox on SubscriptionRoot { importantEmails }
    `);
    const errors = validate(schema, document, [
      withRemainingFragmentWork(0),
      SingleFieldSubscriptionsRule,
    ]);
    expectJSON(errors).toDeepEqual([{ message: 'Validation aborted.' }]);
  });

  it('shares subscription root field work across operations', () => {
    const fragment = `fragment Inbox on SubscriptionRoot {
      ${'importantEmails '.repeat(249)}
    }`;
    const operations = Array.from(
      { length: 200 },
      (_, i) => `subscription Inbox${i} { ...Inbox }`,
    ).join('\n');
    const document = fragment + operations;
    // Each additional subscription revisits the 249 fields of Inbox.
    expectValid(document);
    expectValid(document + 'subscription Extra { importantEmails }');
    expectErrors(
      document +
        'subscription Extra { ...Inbox } subscription Last { ...Inbox }',
    ).toDeepEqual([{ message: 'Validation aborted.' }]);
  });

  it('valid subscription', () => {
    expectValid(`
      subscription ImportantEmails {
        importantEmails
      }
    `);
  });

  it('fails with no root field', () => {
    expectErrors(`
      subscription NoRootField {
      }
    `).toDeepEqual([
      {
        message: 'Subscription "NoRootField" must select one top level field.',
        locations: [{ line: 2, column: 32 }],
      },
    ]);
  });

  it('fails with no root field in anonymous subscription', () => {
    expectErrors(`
      subscription {
      }
    `).toDeepEqual([
      {
        message: 'Anonymous Subscription must select one top level field.',
        locations: [{ line: 2, column: 20 }],
      },
    ]);
  });

  it('fails with no root field through empty fragment', () => {
    expectErrors(`
      subscription {
        ...Empty
      }
      fragment Empty on SubscriptionRoot {
      }
    `).toDeepEqual([
      {
        message: 'Anonymous Subscription must select one top level field.',
        locations: [{ line: 2, column: 20 }],
      },
    ]);
  });

  it('valid subscription with fragment', () => {
    // From https://spec.graphql.org/draft/#example-13061
    expectValid(`
      subscription sub {
        ...newMessageFields
      }

      fragment newMessageFields on SubscriptionRoot {
        newMessage {
          body
          sender
        }
      }
    `);
  });

  it('valid subscription with fragment and field', () => {
    // From https://spec.graphql.org/draft/#example-13061
    expectValid(`
      subscription sub {
        newMessage {
          body
        }
        ...newMessageFields
      }

      fragment newMessageFields on SubscriptionRoot {
        newMessage {
          body
          sender
        }
      }
    `);
  });

  it('fails with more than one root field', () => {
    expectErrors(`
      subscription ImportantEmails {
        importantEmails
        notImportantEmails
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "ImportantEmails" must select only one top level field.',
        locations: [{ line: 4, column: 9 }],
      },
    ]);
  });

  it('fails with more than one root field including introspection', () => {
    expectErrors(`
      subscription ImportantEmails {
        importantEmails
        __typename
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "ImportantEmails" must select only one top level field.',
        locations: [{ line: 4, column: 9 }],
      },
      {
        message:
          'Subscription "ImportantEmails" must not select an introspection top level field.',
        locations: [{ line: 4, column: 9 }],
      },
    ]);
  });

  it('fails with more than one root field including aliased introspection via fragment', () => {
    expectErrors(`
      subscription ImportantEmails {
        importantEmails
        ...Introspection
      }
      fragment Introspection on SubscriptionRoot {
        typename: __typename
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "ImportantEmails" must select only one top level field.',
        locations: [{ line: 7, column: 9 }],
      },
      {
        message:
          'Subscription "ImportantEmails" must not select an introspection top level field.',
        locations: [{ line: 7, column: 9 }],
      },
    ]);
  });

  it('fails with many more than one root field', () => {
    expectErrors(`
      subscription ImportantEmails {
        importantEmails
        notImportantEmails
        spamEmails
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "ImportantEmails" must select only one top level field.',
        locations: [
          { line: 4, column: 9 },
          { line: 5, column: 9 },
        ],
      },
    ]);
  });

  it('fails with many more than one root field via fragments', () => {
    expectErrors(`
      subscription ImportantEmails {
        importantEmails
        ... {
          more: moreImportantEmails
        }
        ...NotImportantEmails
      }
      fragment NotImportantEmails on SubscriptionRoot {
        notImportantEmails
        deleted: deletedEmails
        ...SpamEmails
      }
      fragment SpamEmails on SubscriptionRoot {
        spamEmails
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "ImportantEmails" must select only one top level field.',
        locations: [
          { line: 5, column: 11 },
          { line: 10, column: 9 },
          { line: 11, column: 9 },
          { line: 15, column: 9 },
        ],
      },
    ]);
  });

  it('does not infinite loop on recursive fragments', () => {
    expectErrors(`
      subscription NoInfiniteLoop {
        ...A
      }
      fragment A on SubscriptionRoot {
        ...A
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "NoInfiniteLoop" must select one top level field.',
        locations: [{ line: 2, column: 35 }],
      },
    ]);
  });

  it('fails with many more than one root field via fragments (anonymous)', () => {
    expectErrors(`
      subscription {
        importantEmails
        ... {
          more: moreImportantEmails
          ...NotImportantEmails
        }
        ...NotImportantEmails
      }
      fragment NotImportantEmails on SubscriptionRoot {
        notImportantEmails
        deleted: deletedEmails
        ... {
          ... {
            archivedEmails
          }
        }
        ...SpamEmails
      }
      fragment SpamEmails on SubscriptionRoot {
        spamEmails
        ...NonExistentFragment
      }
    `).toDeepEqual([
      {
        message: 'Anonymous Subscription must select only one top level field.',
        locations: [
          { line: 5, column: 11 },
          { line: 11, column: 9 },
          { line: 12, column: 9 },
          { line: 15, column: 13 },
          { line: 21, column: 9 },
        ],
      },
    ]);
  });

  it('fails with more than one root field in anonymous subscriptions', () => {
    expectErrors(`
      subscription {
        importantEmails
        notImportantEmails
      }
    `).toDeepEqual([
      {
        message: 'Anonymous Subscription must select only one top level field.',
        locations: [{ line: 4, column: 9 }],
      },
    ]);
  });

  it('truncates the subscription name in introspection errors', () => {
    const prefix = 'S'.repeat(100);
    expectErrors(`
      subscription ${prefix}X {
        __typename
      }
    `).toDeepEqual([
      {
        message: `Subscription "${prefix}..." must not select an introspection top level field.`,
        locations: [{ line: 3, column: 9 }],
      },
    ]);
  });

  it('fails with introspection field', () => {
    expectErrors(`
      subscription ImportantEmails {
        __typename
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "ImportantEmails" must not select an introspection top level field.',
        locations: [{ line: 3, column: 9 }],
      },
    ]);
  });

  it('fails with introspection field in anonymous subscription', () => {
    expectErrors(`
      subscription {
        __typename
      }
    `).toDeepEqual([
      {
        message:
          'Anonymous Subscription must not select an introspection top level field.',
        locations: [{ line: 3, column: 9 }],
      },
    ]);
  });

  it('fails with @skip or @include directive', () => {
    expectErrors(`
      subscription RequiredRuntimeValidation($bool: Boolean!) {
        newMessage @include(if: $bool) {
          body
          sender
        }
        disallowedSecondRootField @skip(if: $bool)
      }
    `).toDeepEqual([
      {
        message:
          'Subscription "RequiredRuntimeValidation" must not use `@skip` or `@include` directives in the top level selection.',
        locations: [
          { line: 3, column: 20 },
          { line: 7, column: 35 },
        ],
      },
    ]);
  });

  it('fails with @skip or @include directive in anonymous subscription', () => {
    expectErrors(`
      subscription ($bool: Boolean!) {
        newMessage @include(if: $bool) {
          body
          sender
        }
        disallowedSecondRootField @skip(if: $bool)
      }
    `).toDeepEqual([
      {
        message:
          'Anonymous Subscription must not use `@skip` or `@include` directives in the top level selection.',
        locations: [
          { line: 3, column: 20 },
          { line: 7, column: 35 },
        ],
      },
    ]);
  });

  it('skips if not subscription type', () => {
    const emptySchema = buildSchema(`
      type Query {
        dummy: String
      }
    `);

    expectValidationErrorsWithSchema(
      emptySchema,
      SingleFieldSubscriptionsRule,
      `
        subscription {
          __typename
        }
      `,
    ).toDeepEqual([]);
  });

  it('shared fragment in multiple subscriptions', () => {
    expectValid(`
      subscription sub {
        ...newMessageFields
      }
      subscription other {
        ...newMessageFields
      }

      fragment newMessageFields on SubscriptionRoot {
        newMessage {
          body
          sender
        }
      }
    `);
  });

  it('collects fields with a directive variable', () => {
    expectValid(`
      subscription S($condition: Boolean!) {
        ...newMessageFields @defer(if: $condition)
      }
      fragment newMessageFields on SubscriptionRoot {
        newMessage {
          body
          sender
        }
      }
    `);
  });

  it('collects fields from fragments with different defer conditions', () => {
    expectValid(`
      subscription {
        ...newMessageFields @defer
        ...newMessageFields @defer(if: false)
      }
      fragment newMessageFields on SubscriptionRoot {
        newMessage {
          body
          sender
        }
      }
    `);
  });
});
