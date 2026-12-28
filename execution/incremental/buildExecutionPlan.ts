import { invariant } from '../../jsutils/invariant.ts';
import { isSameSet } from '../../jsutils/isSameSet.ts';
import { SetMap } from '../../jsutils/SetMap.ts';
import type {
  DeferUsage,
  FieldDetailsList,
  GroupedFieldSet,
} from '../collectFields.ts';
/** @internal */
export type DeferUsageSet = ReadonlySet<DeferUsage>;
/** @internal */
export interface ExecutionPlan {
  groupedFieldSet: GroupedFieldSet;
  newGroupedFieldSets: SetMap<DeferUsage, GroupedFieldSet>;
}
/** @internal */
export function buildExecutionPlan(
  originalGroupedFieldSet: GroupedFieldSet,
  parentDeferUsages: DeferUsageSet = new Set<DeferUsage>(),
): ExecutionPlan {
  const groupedFieldSet = new Map<string, FieldDetailsList>();
  const newGroupedFieldSets = new SetMap<
    DeferUsage,
    Map<string, FieldDetailsList>
  >();
  for (const [responseKey, fieldDetailsList] of originalGroupedFieldSet) {
    const filteredDeferUsageSet = getFilteredDeferUsageSet(fieldDetailsList);
    if (isSameSet(filteredDeferUsageSet, parentDeferUsages)) {
      groupedFieldSet.set(responseKey, fieldDetailsList);
      continue;
    }
    const newGroupedFieldSet = newGroupedFieldSets.getOrInsertComputed(
      filteredDeferUsageSet,
      () => new Map(),
    );
    newGroupedFieldSet.set(responseKey, fieldDetailsList);
  }
  return {
    groupedFieldSet,
    newGroupedFieldSets,
  };
}
// Each defer has a single chain of enclosing defers. If an ancestor also
// selected this field, it can deliver the field with its own patch. Check
// only ancestors at shallower depths represented in the set. Defers on
// separate branches can select the same field independently.
function getFilteredDeferUsageSet(
  fieldDetailsList: FieldDetailsList,
): ReadonlySet<DeferUsage> {
  const filteredDeferUsageSet = new Set<DeferUsage>();
  for (const fieldDetails of fieldDetailsList) {
    const deferUsage = fieldDetails.deferUsage;
    if (deferUsage === undefined) {
      filteredDeferUsageSet.clear();
      return filteredDeferUsageSet;
    }
    filteredDeferUsageSet.add(deferUsage);
  }
  // A field's only defer cannot be masked by another defer on that field.
  if (filteredDeferUsageSet.size === 1) {
    return filteredDeferUsageSet;
  }
  const depths = new Set<number>();
  for (const deferUsage of filteredDeferUsageSet) {
    depths.add(deferUsage.depth);
  }
  if (depths.size > 1) {
    for (const deferUsage of filteredDeferUsageSet) {
      for (const depth of depths) {
        if (
          depth < deferUsage.depth &&
          filteredDeferUsageSet.has(ancestorAtDepth(deferUsage, depth))
        ) {
          filteredDeferUsageSet.delete(deferUsage);
          break;
        }
      }
    }
  }
  return filteredDeferUsageSet;
}
function ancestorAtDepth(deferUsage: DeferUsage, depth: number): DeferUsage {
  // Take each jump that fits. If it would pass the target, one parent step
  // exposes the two equal jumps it combines. This costs constant work per
  // jump size and O(log depth) steps for the lookup.
  let ancestor = deferUsage;
  while (ancestor.depth > depth) {
    const { parentDeferUsage, jump } = ancestor;
    if (!(parentDeferUsage !== undefined && jump !== undefined))
      invariant(false);
    ancestor = jump.depth >= depth ? jump : parentDeferUsage;
  }
  return ancestor;
}
