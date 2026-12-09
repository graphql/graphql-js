import { describe, it } from 'node:test';

import { expect } from 'chai';

import { invariant } from '../../jsutils/invariant.ts';

import { parse } from '../../language/parser.ts';

import { buildSchema } from '../../utilities/buildASTSchema.ts';

import { collectFields } from '../collectFields.ts';
import { validateExecutionArgs } from '../execute.ts';

const schema = buildSchema(`
  type Query {
    field: String
  }
`);

function collectRootFields(query: string) {
  const validatedExecutionArgs = validateExecutionArgs({
    schema,
    document: parse(query),
  });

  invariant('operation' in validatedExecutionArgs);

  const { operation, fragments, variableValues } = validatedExecutionArgs;

  const queryType = schema.getQueryType();

  invariant(queryType != null);

  return collectFields(
    schema,
    fragments,
    variableValues,
    queryType,
    operation.selectionSet,
    false,
  );
}

describe('collectFields', () => {
  describe('overlapping fragment spreads', () => {
    it('should not collect a deferred spread after a non-deferred spread has been collected', () => {
      const { newDeferUsages } = collectRootFields(`
        query {
          ...FragmentName
          ...FragmentName @defer
        }
        fragment FragmentName on Query {
          field
        }
      `);

      expect(newDeferUsages).to.have.lengthOf(0);
    });

    it('should collect a non-deferred spread after a deferred spread has been collected', () => {
      const { groupedFieldSet } = collectRootFields(`
        query {
          ...FragmentName @defer
          ...FragmentName
        }
        fragment FragmentName on Query {
          field
        }
      `);

      const fieldDetailsList = groupedFieldSet.get('field');

      invariant(fieldDetailsList != null);

      expect(fieldDetailsList).to.have.lengthOf(2);
    });

    it('should not collect a non-deferred spread after a non-deferred spread has been collected', () => {
      const { groupedFieldSet } = collectRootFields(`
        query {
          ...FragmentName
          ...FragmentName
        }
        fragment FragmentName on Query {
          field
        }
      `);

      const fieldDetailsList = groupedFieldSet.get('field');

      invariant(fieldDetailsList != null);

      expect(fieldDetailsList).to.have.lengthOf(1);
    });

    it('should not collect a spread after a spread has been collected in the same defer context', () => {
      const { newDeferUsages, groupedFieldSet } = collectRootFields(`
        query {
          ... @defer {
            ...FragmentName
            ...FragmentName
          }
        }
        fragment FragmentName on Query {
          field
        }
      `);

      expect(newDeferUsages).to.have.lengthOf(1);
      const fieldDetailsList = groupedFieldSet.get('field');

      invariant(fieldDetailsList != null);

      expect(fieldDetailsList).to.have.lengthOf(1);
    });

    it('should inline new defers when a fragment exceeds its visit limit', () => {
      const spreads = Array.from(
        { length: 100 },
        (_, i) => `...Fields @defer(label: "group${i}")`,
      );
      const { groupedFieldSet, newDeferUsages } = collectRootFields(`
        {
          ${spreads.join('\n          ')}
          ... @defer {
            sibling: field
            ... @defer {
              ...Fields
              ...Child @defer(label: "child")
              ...Child
            }
          }
          ...Fields @defer
          ...Other @defer(label: "other")
        }
        fragment Fields on Query { field }
        fragment Child on Query { child: field }
        fragment Other on Query { other: field }
      `);

      const fields = groupedFieldSet.get('field');
      invariant(fields !== undefined);
      expect(fields).to.have.lengthOf(101);
      expect(fields.every((field) => field.deferUsage === undefined)).to.equal(
        true,
      );
      expect(groupedFieldSet.get('sibling')).to.have.lengthOf(1);
      expect(groupedFieldSet.get('child')).to.have.lengthOf(1);
      expect(groupedFieldSet.get('other')).to.have.lengthOf(1);
      expect(newDeferUsages).to.have.lengthOf(0);
    });

    it('prevents infinite loops from circular deferred fragment spreads', () => {
      const { newDeferUsages } = collectRootFields(`
        query {
          ...FragmentOne @defer(label: "Foo")
        }
        fragment FragmentOne on Query {
          ...FragmentTwo @defer(label: "Bar")
          field
        }
        fragment FragmentTwo on Query {
          ...FragmentThree @defer(label: "Baz")
        }
        fragment FragmentThree on Query {
          ...FragmentOne @defer(label: "Qux")
          field
        }
      `);

      expect(newDeferUsages).to.have.lengthOf(4);
    });
  });
});
